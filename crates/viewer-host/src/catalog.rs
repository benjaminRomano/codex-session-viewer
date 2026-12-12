//! The HTTP surface accepts only numeric snapshot keys. Paths originate here.
pub mod graders;
use rayon::prelude::*;
use serde_json::{json, Value};
use session_parser::{details::DetailParser, Engine, SessionMetadata};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::SystemTime,
};

#[derive(Clone)]
struct Entry {
    path: PathBuf,
    size: u64,
    modified: SystemTime,
    meta: SessionMetadata,
    offsets: std::sync::Arc<Vec<u64>>,
}

#[derive(Default)]
pub struct Catalog {
    entries: Vec<Entry>,
    revision: u64,
    titles: HashMap<String, String>,
}

fn invalid() -> io::Error {
    io::Error::other("Invalid or changed rollout")
}

fn discover(dir: &Path, paths: &mut Vec<PathBuf>) -> io::Result<()> {
    match dir.symlink_metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
        Ok(m) if !m.is_dir() => return Ok(()),
        _ => {}
    }
    for item in fs::read_dir(dir)? {
        let item = item?;
        let ty = item.file_type()?;
        if ty.is_dir() {
            discover(&item.path(), paths)?
        }
        if ty.is_file()
            && item
                .file_name()
                .to_str()
                .is_some_and(|n| n.starts_with("rollout-") && n.ends_with(".jsonl"))
        {
            paths.push(item.path());
        }
    }
    Ok(())
}

// At most a single incomplete Unicode scalar crosses a buffer boundary.
fn stream(mut input: impl Read, mut accept: impl FnMut(&str) -> bool) -> io::Result<()> {
    let mut buf = vec![0; 256 * 1024];
    let mut left = 0;
    loop {
        let read = input.read(&mut buf[left..])?;
        if read == 0 {
            return if left == 0 { Ok(()) } else { Err(invalid()) };
        }
        let n = left + read;
        let valid = match std::str::from_utf8(&buf[..n]) {
            Ok(text) => text,
            Err(e) if e.error_len().is_none() => {
                std::str::from_utf8(&buf[..e.valid_up_to()]).map_err(|_| invalid())?
            }
            Err(_) => return Err(invalid()),
        };
        if !accept(valid) {
            return Ok(());
        }
        let used = valid.len();
        buf.copy_within(used..n, 0);
        left = n - used;
    }
}

impl Entry {
    fn scan(path: &Path, old: Option<&Self>) -> io::Result<(Self, bool)> {
        let info = path.symlink_metadata()?;
        if !info.is_file() {
            return Err(invalid());
        }
        let (size, modified) = (info.len(), info.modified()?);
        if let Some(cached) = old.filter(|e| e.modified == modified && e.size == size) {
            return Ok((cached.clone(), true));
        }
        let mut engine = Engine::new(true);
        stream(File::open(path)?.take(size), |text| {
            engine.push(text);
            true
        })?;
        let meta = engine.finish().metadata.clone();
        let stem = path
            .file_stem()
            .and_then(|p| p.to_str())
            .ok_or_else(invalid)?;
        if meta.id.is_empty()
            || meta.id == "unknown"
            || stem
                .get(stem.len().saturating_sub(36)..)
                .is_some_and(|suffix| {
                    suffix.len() == 36
                        && suffix.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
                        && !suffix.eq_ignore_ascii_case(&meta.id)
                })
        {
            return Err(invalid());
        }
        Ok((
            Self {
                path: path.to_owned(),
                size,
                modified,
                meta,
                offsets: Default::default(),
            },
            false,
        ))
    }

    fn open(&self, home: &Path) -> io::Result<File> {
        let path = self.path.canonicalize()?;
        if path != self.path
            || !(path.starts_with(home.join("sessions"))
                || path.starts_with(home.join("archived_sessions")))
        {
            return Err(invalid());
        }
        let file = File::open(path)?;
        let m = file.metadata()?;
        // An active rollout may have grown since enumeration. Read only its indexed prefix.
        if m.len() < self.size || (m.len() == self.size && m.modified()? != self.modified) {
            return Err(invalid());
        }
        Ok(file)
    }

    fn trace(&mut self, home: &Path) -> io::Result<Vec<u8>> {
        let file = self.open(home)?;
        let mut parser = Engine::new(false);
        let mut offsets = vec![0];
        let mut base = 0;
        stream(file.take(self.size), |text| {
            if offsets.len() < 1_000_000 {
                offsets.extend(
                    memchr::memchr_iter(b'\n', text.as_bytes())
                        .take(1_000_000 - offsets.len())
                        .map(|i| base + i as u64 + 1),
                );
            }
            base += text.len() as u64;
            parser.push(text);
            true
        })?;
        if offsets.len() < 1_000_000 {
            offsets.push(base)
        }
        self.offsets = offsets.into();
        let parsed = parser.finish();
        if parsed.metadata.id != self.meta.id {
            return Err(invalid());
        }
        Ok(serde_json::to_vec(parsed)?)
    }
    fn detail(&self, home: &Path, mut selector: Value) -> io::Result<Vec<u8>> {
        let mut file = self.open(home)?;
        let fields = ["sourceLine", "outputLine"];
        let mut lines: Vec<_> = fields
            .iter()
            .filter_map(|k| selector[k].as_u64())
            .map(|n| n as usize)
            .collect();
        lines.sort_unstable();
        lines.dedup();
        let seek = !lines.is_empty() && lines.iter().all(|n| *n > 0 && *n < self.offsets.len());
        if seek {
            for k in fields {
                if let Some(line) = selector[k].as_u64() {
                    selector[k] = json!(
                        lines
                            .binary_search(&(line as usize))
                            .map_err(|_| invalid())?
                            + 1
                    )
                }
            }
        }
        let mut parser = DetailParser::new(&selector.to_string()).map_err(|_| invalid())?;
        let mut push = |text: &str| {
            parser.push(text);
            !parser.is_done()
        };
        if seek {
            for line in lines {
                let from = self.offsets[line - 1];
                file.seek(SeekFrom::Start(from))?;
                stream((&mut file).take(self.offsets[line] - from), &mut push)?;
            }
        } else {
            stream(file.take(self.size), push)?
        }
        Ok(parser.finish().into_bytes())
    }
}

impl Catalog {
    pub fn request(&mut self, home: &Path, request: Value) -> io::Result<Vec<u8>> {
        if request["op"] == "list" {
            let mut files = Vec::new();
            for root in ["sessions", "archived_sessions"] {
                discover(&home.join(root), &mut files)?
            }
            files.sort();
            self.titles.clear();
            let index = home.join("session_index.jsonl");
            if index.symlink_metadata().is_ok_and(|m| m.is_file()) {
                for line in BufReader::new(File::open(index)?).lines() {
                    let Ok(row) = serde_json::from_str::<Value>(&line?) else {
                        continue;
                    };
                    if let (Some(id), Some(name)) =
                        (row["id"].as_str(), row["thread_name"].as_str())
                    {
                        if !name.trim().is_empty() {
                            self.titles.insert(id.into(), name.into());
                        }
                    }
                }
            }
            let cache: HashMap<_, _> = self.entries.iter().map(|e| (&e.path, e)).collect();
            let results: Vec<_> = files
                .par_iter()
                .map(|path| Entry::scan(path, cache.get(path).copied()))
                .collect();
            let hits = results
                .iter()
                .filter(|r| matches!(r, Ok((_, true))))
                .count();
            self.entries = results
                .into_iter()
                .flatten()
                .map(|(entry, _)| entry)
                .collect();
            self.revision += 1;
            let mut rows = Vec::new();
            for (key, e) in self.entries.iter().enumerate() {
                let mut row = serde_json::to_value(&e.meta)?;
                if let Some(name) = self.titles.get(&e.meta.id) {
                    row["title"] = json!(name)
                }
                row["key"] = json!(key);
                row["path"] = json!(e.path.strip_prefix(home).map_err(|_| invalid())?);
                row["archived"] = json!(e.path.starts_with(home.join("archived_sessions")));
                row["size"] = json!(e.size);
                row["modified"] = json!(e
                    .modified
                    .duration_since(SystemTime::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis());
                rows.push(row);
            }
            return Ok(serde_json::to_vec(
                &json!({"revision":self.revision,"sessions":rows,"cacheHits":hits,"errors":files.len()-self.entries.len()}),
            )?);
        }
        if request["revision"] != self.revision {
            return Err(invalid());
        }
        let key = request["key"].as_u64().ok_or_else(invalid)? as usize;
        let entry = self.entries.get_mut(key).ok_or_else(invalid)?;
        match request["op"].as_str() {
            Some("trace") => entry.trace(home),
            Some("detail") => entry.detail(home, request["selector"].clone()),
            _ => Err(invalid()),
        }
    }
}
