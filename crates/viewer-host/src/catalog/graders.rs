//! Optional local graders. The only persistent session data is a hashed
//! snapshot identifier, score, short explanation and timestamp.
use super::{invalid, stream, Catalog, Entry};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use session_parser::{Engine, ParsedSession};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::{self, Read},
    path::{Path, PathBuf},
    time::SystemTime,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn database() -> Result<Connection> {
    let dir = env::var_os("VIEWER_DATA_DIR")
        .map(PathBuf::from)
        .or_else(|| {
            env::var_os("HOME").map(|p| PathBuf::from(p).join(".local/share/codex-session-viewer"))
        })
        .filter(|p| p.is_absolute())
        .ok_or_else(invalid)?;
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&dir)?;
    let metadata = dir.symlink_metadata()?;
    if !metadata.is_dir() {
        return Err(invalid().into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o077 != 0 {
            return Err(invalid().into());
        }
    }
    let path = dir.join("graders.sqlite3");
    if path.symlink_metadata().is_ok_and(|m| !m.is_file()) {
        return Err(invalid().into());
    }
    let db = Connection::open(path)?;
    init(&db)?;
    Ok(db)
}

fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "PRAGMA foreign_keys=ON;
    PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS graders(
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, kind TEXT NOT NULL,
      prompt TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS scores(
      grader INTEGER NOT NULL REFERENCES graders(id) ON DELETE CASCADE,
      snapshot BLOB NOT NULL, score INTEGER NOT NULL CHECK(score BETWEEN 1 AND 5),
      graded INTEGER NOT NULL DEFAULT(unixepoch()),
      PRIMARY KEY(grader,snapshot));",
    )?;
    // Existing installations have numeric scores without explanations.
    let tx = db.unchecked_transaction()?;
    if !tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('scores') WHERE name='explanation')",
        [],
        |row| row.get::<_, bool>(0),
    )? {
        tx.execute_batch("ALTER TABLE scores ADD COLUMN explanation TEXT NOT NULL DEFAULT '';")?;
    }
    tx.commit()?;
    Ok(())
}

fn value(body: &Value, key: &str) -> io::Result<i64> {
    body[key].as_i64().filter(|i| *i > 0).ok_or_else(invalid)
}

fn text<'a>(body: &'a Value, key: &str, max: usize) -> io::Result<&'a str> {
    body[key]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= max && !s.contains('\0'))
        .ok_or_else(invalid)
}

fn write(db: &mut Connection, body: &Value) -> Result<Value> {
    let tx = db.transaction()?;
    let id = if body["action"] == "delete" {
        let id = value(body, "id")?;
        if tx.execute(
            "DELETE FROM graders WHERE id=? AND version=?",
            params![id, value(body, "version")?],
        )? != 1
        {
            return Err(invalid().into());
        }
        id
    } else {
        let name = text(body, "name", 160)?;
        let kind = text(body, "kind", 12)?;
        if !matches!(kind, "literal" | "prompt" | "failures") {
            return Err(invalid().into());
        }
        let prompt = if kind == "failures" {
            ""
        } else {
            text(body, "prompt", 4096)?
        };
        if body["id"].is_null() {
            tx.execute(
                "INSERT INTO graders(name,kind,prompt) VALUES(?,?,?)",
                params![name, kind, prompt],
            )?;
            tx.last_insert_rowid()
        } else {
            let id = value(body, "id")?;
            let updated = tx.execute(
                "UPDATE graders SET name=?,kind=?,prompt=?,version=version+1 WHERE id=? AND version=?",
                params![name,kind,prompt,id,value(body,"version")?],
            )?;
            if updated != 1 {
                return Err(invalid().into());
            }
            tx.execute("DELETE FROM scores WHERE grader=?", [id])?;
            id
        }
    };
    tx.commit()?;
    Ok(json!({"id":id}))
}

fn bridge() -> Option<PathBuf> {
    if !cfg!(unix) {
        return None;
    }
    env::var_os("VIEWER_GRADER_SOCKET")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
}

// Include the backend version so switching models can explicitly invalidate old scores.
fn snapshot(entry: &Entry) -> Vec<u8> {
    let mut hash = Sha256::new();
    hash.update(b"trace-rubric-v2");
    hash.update(entry.size.to_le_bytes());
    hash.update(
        entry
            .modified
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
            .to_le_bytes(),
    );
    hash.update(entry.path.as_os_str().as_encoded_bytes());
    if let Some(path) = bridge() {
        let version = env::var("VIEWER_GRADER_VERSION").unwrap_or_default();
        if !version.starts_with("apple-on-device-") {
            hash.update(path.as_os_str().as_encoded_bytes());
        }
        hash.update(version);
    }
    hash.finalize().to_vec()
}

fn list(db: &Connection, entries: &[Entry]) -> Result<Value> {
    let mut graders = Vec::new();
    let mut stmt = db.prepare("SELECT id,name,kind,prompt,version FROM graders ORDER BY id")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        graders.push(json!({"id":row.get::<_,i64>(0)?,"name":row.get::<_,String>(1)?,
        "kind":row.get::<_,String>(2)?,"prompt":row.get::<_,String>(3)?,"version":row.get::<_,i64>(4)?}));
    }
    let keys: std::collections::HashMap<_, _> = entries
        .iter()
        .enumerate()
        .map(|(i, e)| (snapshot(e), i))
        .collect();
    let mut scores = Vec::new();
    let mut stmt = db.prepare("SELECT grader,snapshot,score,graded,explanation FROM scores")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        if let Some(key) = keys.get(&row.get::<_, Vec<u8>>(1)?) {
            scores.push(json!({"id":row.get::<_,i64>(0)?,"key":key,"score":row.get::<_,u8>(2)?,"graded":row.get::<_,i64>(3)?,"explanation":row.get::<_,String>(4)?}));
        }
    }
    Ok(
        json!({"graders":graders,"scores":scores,"bridge":bridge().is_some(),"apple":env::var("VIEWER_GRADER_VERSION").is_ok_and(|s|s.starts_with("apple-on-device-"))}),
    )
}

struct Decision {
    score: u8,
    explanation: String,
}

fn operations(session: &ParsedSession) -> impl Iterator<Item = &session_parser::Span> {
    session
        .spans
        .iter()
        // Message and reasoning records can also carry IDs. Only count tool tracks.
        .filter(|s| {
            s.call_id.is_some()
                && s.source_line.is_some()
                && matches!(
                    s.track.as_str(),
                    "code"
                        | "shell"
                        | "files"
                        | "skills"
                        | "tools"
                        | "approval"
                        | "web"
                        | "agent_wait"
                        | "agent_dispatch"
                        | "agent_messages"
                )
                && s.name != "Agent message received"
        })
}

fn has_failed(s: &session_parser::Span) -> bool {
    matches!(s.status.as_str(), "error" | "failed")
}

fn has_outcome(s: &session_parser::Span) -> bool {
    has_failed(s)
        || (s.status == "complete" && s.process_state.as_deref() != Some("running at return"))
}

// Use the same predicate for scoring and the on-demand evidence query.
// No call identifiers, arguments or extra session content are persisted.
fn local_matches<'a>(
    session: &'a ParsedSession,
    kind: &str,
    prompt: &str,
) -> (usize, Vec<&'a session_parser::Span>) {
    let needle = prompt.to_lowercase();
    let mut total = 0;
    let hits = operations(session)
        .filter(|s| kind != "failures" || has_outcome(s))
        .inspect(|_| total += 1)
        .filter(|s| {
            if kind == "failures" {
                return has_failed(s);
            }
            [Some(s.name.as_str()), s.code.as_deref(), s.args.as_deref()]
                .into_iter()
                .flatten()
                .any(|part| part.to_lowercase().contains(&needle))
        })
        .collect();
    (total, hits)
}

fn evaluate(session: &ParsedSession, kind: &str, prompt: &str) -> Result<Decision> {
    if matches!(kind, "literal" | "failures") {
        let (total, hits) = local_matches(session, kind, prompt);
        let count = hits.len();
        let lines: Vec<_> = hits
            .iter()
            .take(6)
            .map(|span| span.source_line.unwrap_or_default().to_string())
            .collect();
        let mut explanation = if kind == "failures" {
            format!("{count} of {total} tool calls with recorded outcomes failed.")
        } else {
            format!("{count} of {total} tool calls matched.")
        };
        if count > 0 {
            let prefix = if count > 6 {
                "First matches on lines"
            } else if count == 1 {
                "Source line"
            } else {
                "Source lines"
            };
            explanation.push_str(&format!(" {prefix} {}.", lines.join(", ")));
        }
        if total == 0 {
            return Err(invalid().into());
        }
        return Ok(Decision {
            score: 5 - count.min(4) as u8,
            explanation,
        });
    }
    // Keep free-form messages, tool outputs, paths and arguments out of the adapter.
    // Send only bounded operation names/statuses in trace order, or reject oversized requests.
    let mut tracks = std::collections::BTreeMap::new();
    let mut errors = 0;
    let actions = operations(session)
        .map(|s| {
            *tracks.entry(&s.track).or_insert(0usize) += 1;
            errors += usize::from(has_failed(s));
            json!({"name":s.name,"track":s.track,"status":s.status,"line":s.source_line})
        })
        .collect::<Vec<_>>();
    let request = serde_json::to_vec(
        &json!({"schema":1,"prompt":prompt,"actions":actions,"turns":session.turns.len()}),
    )?;
    if request.len() > 1024 * 1024 {
        return Err(invalid().into());
    }
    let mut result = ask(&bridge().ok_or_else(invalid)?, &request)?;
    let counts = tracks
        .into_iter()
        .map(|(track, count)| format!("{track} {count}"))
        .collect::<Vec<_>>()
        .join(", ");
    if result.explanation.is_empty() {
        result.explanation = "Adapter supplied no explanation.".into();
    }
    result
        .explanation
        .push_str(&format!("\nCalls by track · {counts} · Errors {errors}"));
    Ok(result)
}

#[cfg(unix)]
fn ask(path: &Path, request: &[u8]) -> Result<Decision> {
    use std::{
        io::{BufReader, Write},
        os::unix::net::UnixStream,
        time::Duration,
    };
    let mut socket = UnixStream::connect(path)?;
    let timeout = Some(Duration::from_secs(30));
    socket.set_write_timeout(timeout)?;
    socket.set_read_timeout(timeout)?;
    socket.write_all(request)?;
    socket.write_all(b"\n")?;
    read_score(BufReader::new(socket.take(4097)))
}

#[cfg(unix)]
fn read_score(mut reader: impl std::io::BufRead) -> Result<Decision> {
    let mut reply = String::new();
    reader.read_line(&mut reply)?;
    if reply.len() > 4096 || !reply.ends_with('\n') {
        return Err(invalid().into());
    }
    let result: Value = serde_json::from_str(&reply)?;
    let score = value(&result, "score")?;
    if score > 5 {
        return Err(invalid().into());
    }
    let explanation = if result.get("explanation").is_some() {
        text(&result, "explanation", 1600)?.to_owned()
    } else {
        String::new()
    };
    Ok(Decision {
        score: score as u8,
        explanation,
    })
}

#[cfg(not(unix))]
fn ask(_: &Path, _: &[u8]) -> Result<Decision> {
    Err(invalid().into())
}

fn run(db: &Connection, home: &Path, entry: &Entry, body: &Value) -> Result<Value> {
    let id = value(body, "id")?;
    let version = value(body, "version")?;
    let (kind, prompt): (String, String) = db.query_row(
        "SELECT kind,prompt FROM graders WHERE id=? AND version=?",
        params![id, version],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let key = snapshot(entry);
    let file = entry.open(home)?;
    let cached = db
        .query_row(
            "SELECT score,explanation FROM scores WHERE grader=? AND snapshot=?",
            params![id, key],
            |r| Ok((r.get::<_, u8>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?;
    let evidence = body["evidence"] == true;
    if evidence {
        if cached.is_none() || !matches!(kind.as_str(), "literal" | "failures") {
            return Err(invalid().into());
        }
    } else if let Some((score, explanation)) = cached {
        return Ok(json!({"score":score,"explanation":explanation,"cached":true}));
    }
    let mut parser = Engine::new(false);
    stream(file.take(entry.size), |s| {
        parser.push(s);
        true
    })?;
    let trace = parser.finish();
    if trace.metadata.id != entry.meta.id {
        return Err(invalid().into());
    }
    if trace.metadata.malformed_lines > 0 || trace.metadata.oversized_lines > 0 {
        return Ok(json!({"unavailable":"Incomplete"}));
    }
    if operations(trace).next().is_none() {
        return Ok(json!({"unavailable":"No calls"}));
    }
    if evidence {
        let (_, hits) = local_matches(trace, &kind, &prompt);
        let ids = hits.iter().take(100).map(|s| &s.id).collect::<Vec<_>>();
        return Ok(json!({"ids":ids,"total":hits.len()}));
    }
    if kind == "failures" && !operations(trace).any(has_outcome) {
        return Ok(json!({"unavailable":"No outcomes"}));
    }
    let Decision { score, explanation } = evaluate(trace, &kind, &prompt)?;
    let inserted = db.execute(
        "INSERT INTO scores(grader,snapshot,score,explanation) SELECT id,?,?,? FROM graders WHERE id=? AND version=?",
        params![key,score,explanation,id,version],
    )?;
    if inserted != 1 {
        return Err(invalid().into());
    }
    Ok(json!({"score":score,"explanation":explanation,"cached":false}))
}

impl Catalog {
    pub fn graders(&self, body: &Value) -> io::Result<Vec<u8>> {
        if body["revision"] != self.revision {
            return Err(invalid());
        }
        let mut db = database().map_err(|_| invalid())?;
        let result = match body["action"].as_str() {
            Some("list") => list(&db, &self.entries),
            Some("save" | "delete") => write(&mut db, body),
            _ => return Err(invalid()),
        }
        .map_err(|_| invalid())?;
        Ok(serde_json::to_vec(&result)?)
    }

    pub fn grade_task(
        &self,
        home: PathBuf,
        body: Value,
    ) -> io::Result<impl FnOnce() -> io::Result<Vec<u8>> + Send + 'static> {
        if body["revision"] != self.revision {
            return Err(invalid());
        }
        let entry = self
            .entries
            .get(body["key"].as_u64().ok_or_else(invalid)? as usize)
            .ok_or_else(invalid)?
            .clone();
        Ok(move || {
            let db = database().map_err(|_| invalid())?;
            let result = run(&db, &home, &entry, &body).map_err(|_| invalid())?;
            Ok(serde_json::to_vec(&result)?)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Result<(Connection, PathBuf, Entry)> {
        let db = Connection::open_in_memory()?;
        init(&db)?;
        let home = env::temp_dir().join(format!(
            "grader-test-{}",
            getrandom::u64().map_err(|_| invalid())?
        ));
        let sessions = home.join("sessions");
        fs::create_dir_all(&sessions)?;
        let path = sessions.join("rollout-root.jsonl");
        fs::write(
            &path,
            include_bytes!("../../../../public/demo/demo-root.jsonl"),
        )?;
        let entry = Entry::scan(&path, None)?.0;
        Ok((
            db,
            home.canonicalize()?,
            Entry {
                path: path.canonicalize()?,
                ..entry
            },
        ))
    }

    #[test]
    fn upgrades_existing_scores_once() -> Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(
            "CREATE TABLE scores(grader INTEGER, snapshot BLOB, score INTEGER, graded INTEGER);
        INSERT INTO scores VALUES(1,X'00',4,10);",
        )?;
        init(&db)?;
        init(&db)?;
        let data: (u8, String) = db.query_row("SELECT score,explanation FROM scores", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?;
        assert_eq!(data, (4, String::new()));
        Ok(())
    }

    #[test]
    fn score_cache_is_snapshot_scoped_and_edits_are_atomic() -> Result<()> {
        let (mut db, home, entry) = fixture()?;
        let create = json!({"name":"Find commands","kind":"literal","prompt":"RG --FILES"});
        let id = write(&mut db, &create)?["id"].clone();
        let mut body = json!({"id":id,"version":1});
        let first = run(&db, &home, &entry, &body)?;
        assert_eq!(first["score"], 4);
        assert_eq!(first["cached"], false);
        assert!(first["explanation"]
            .as_str()
            .unwrap()
            .contains("Source line 5."));
        let cached = run(&db, &home, &entry, &body)?;
        assert_eq!(cached["cached"], true);
        assert_eq!(cached["explanation"], first["explanation"]);
        let evidence = json!({"id":id,"version":1,"evidence":true});
        let matches = run(&db, &home, &entry, &evidence)?;
        assert_eq!(matches["total"], 1);
        assert_eq!(matches["ids"].as_array().unwrap().len(), 1);
        assert!(!matches.to_string().contains("rg --files"));
        let entries = std::slice::from_ref(&entry);
        assert_eq!(list(&db, entries)?["scores"][0]["score"], 4);
        let mut changed = entry.clone();
        changed.size += 1;
        assert_eq!(list(&db, &[changed])?["scores"], json!([]));
        let edit = json!({"id":id,"version":1,"name":"Many","kind":"literal","prompt":"."});
        write(&mut db, &edit)?;
        assert!(write(&mut db, &edit).is_err());
        assert!(run(&db, &home, &entry, &body).is_err());
        assert!(run(&db, &home, &entry, &evidence).is_err());
        assert_eq!(list(&db, entries)?["scores"], json!([]));
        body["version"] = json!(2);
        assert_eq!(run(&db, &home, &entry, &body)?["score"], 1);
        body["action"] = json!("delete");
        write(&mut db, &body)?;
        let data = list(&db, entries)?;
        assert_eq!(data["scores"], json!([]));
        assert_eq!(data["graders"], json!([]));
        fs::remove_dir_all(home)?;
        Ok(())
    }

    #[test]
    fn local_failure_rule_uses_recorded_tool_errors_only() -> Result<()> {
        let (mut db, home, entry) = fixture()?;
        let id = write(&mut db, &json!({"name":"Tool errors","kind":"failures"}))?["id"].clone();
        let mut body = json!({"id":id,"version":1,"evidence":true});
        assert!(run(&db, &home, &entry, &body).is_err());
        fs::write(
            &entry.path,
            include_bytes!(
                "../../../../tests/fixtures/rollouts/archived_sessions/rollout-review.jsonl"
            ),
        )?;
        let review = Entry::scan(&entry.path, None)?.0;
        body["evidence"] = json!(false);
        let result = run(&db, &home, &review, &body)?;
        assert_eq!(result["score"], 4);
        assert!(result["explanation"]
            .as_str()
            .unwrap()
            .contains("Source line 6."));
        body["evidence"] = json!(true);
        let hits = run(&db, &home, &review, &body)?;
        assert_eq!(hits["total"], 1);
        assert_eq!(hits, run(&db, &home, &review, &body)?);
        fs::write(
            &entry.path,
            include_bytes!("../../../../tests/fixtures/rollouts/sessions/rollout-audit.jsonl"),
        )?;
        let audit = Entry::scan(&entry.path, None)?.0;
        let mut parser = Engine::new(false);
        parser.push(&fs::read_to_string(&audit.path)?);
        let trace = parser.finish();
        assert!(operations(trace)
            .any(|s| s.process_state.as_deref() == Some("running at return") && !has_outcome(s)));
        assert!(operations(trace).any(|s| s.status == "incomplete" && !has_outcome(s)));
        fs::remove_dir_all(home)?;
        Ok(())
    }

    #[test]
    fn messages_with_identifiers_are_not_tool_calls() -> Result<()> {
        let mut parser = Engine::new(false);
        parser.push(r#"{"timestamp":"2026-10-01T00:00:00Z","type":"response_item","payload":{"type":"message","id":"reply","role":"assistant","phase":"commentary","content":[{"type":"output_text","text":"hello"}]}}"#);
        let trace = parser.finish();
        let message = trace
            .spans
            .iter()
            .find(|s| s.call_id.as_deref() == Some("reply"))
            .expect("message with identifier");
        assert!(evaluate(trace, "literal", &message.name).is_err());
        Ok(())
    }

    #[test]
    fn invalid_rubrics_and_malformed_records_never_score() -> Result<()> {
        let (mut db, home, entry) = fixture()?;
        assert!(write(
            &mut db,
            &json!({"kind":"literal","prompt":" ","name":"bad"})
        )
        .is_err());
        assert!(write(&mut db, &json!({"kind":"remote","prompt":"x","name":"bad"})).is_err());
        write(
            &mut db,
            &json!({"kind":"literal","prompt":"x","name":"good"}),
        )?;
        use std::io::Write;
        writeln!(
            fs::OpenOptions::new().append(true).open(&entry.path)?,
            "\n{{bad"
        )?;
        let malformed = Entry::scan(&entry.path, None)?.0;
        assert_eq!(
            run(&db, &home, &malformed, &json!({"id":1,"version":1}))?["unavailable"],
            "Incomplete"
        );
        assert_eq!(list(&db, &[malformed])?["scores"], json!([]));
        fs::remove_dir_all(home)?;
        Ok(())
    }

    #[test]
    #[cfg(unix)]
    fn local_adapter_must_supply_integer_in_range() -> Result<()> {
        for reply in ["0", "6", "2.5", "\"4\"", "null"] {
            assert!(read_score(format!("{{\"score\":{reply}}}\n").as_bytes()).is_err());
        }
        assert_eq!(read_score(&b"{\"score\":1}\n"[..])?.score, 1);
        assert_eq!(read_score(&b"{\"score\":5}\n"[..])?.score, 5);
        let response = read_score(&b"{\"score\":3,\"explanation\":\"Three retries.\"}\n"[..])?;
        assert_eq!(response.explanation, "Three retries.");
        assert!(read_score(&b"{\"score\":4,\"explanation\":false}\n"[..]).is_err());
        assert!(read_score(&b"{\"score\":5}"[..]).is_err());
        Ok(())
    }
}
