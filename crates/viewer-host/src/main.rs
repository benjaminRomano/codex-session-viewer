mod catalog;
use catalog::Catalog;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::{
    env, fs,
    io::{self, Read, Write},
    path::Path,
};
use tiny_http::{Header, Method, Request, Response, Server};

fn header<'a>(req: &'a Request, name: &'static str) -> Option<&'a str> {
    let mut matches = req.headers().iter().filter(|h| h.field.equiv(name));
    let value = matches.next()?.value.as_str();
    matches.next().is_none().then_some(value)
}
fn asset(route: &str) -> Option<(Vec<u8>, &'static str)> {
    let route = route.split('?').next()?;
    let (name, mime) = if route == "/" || route.starts_with("/session/") {
        ("index.html", "text/html; charset=utf-8")
    } else {
        let path = route.strip_prefix('/')?;
        let (folder, file) = path.split_once('/')?;
        if !file
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        {
            return None;
        }
        let mime = match (folder, file.rsplit('.').next()?) {
            ("assets", "js") => "text/javascript",
            ("assets", "css") => "text/css",
            ("assets", "wasm") => "application/wasm",
            ("demo", "jsonl")
                if matches!(
                    file,
                    "demo-parser.jsonl"
                        | "demo-root.jsonl"
                        | "demo-review.jsonl"
                        | "demo-timeline.jsonl"
                ) =>
            {
                "application/jsonl"
            }
            _ => return None,
        };
        (path, mime)
    };
    let path = Path::new("dist").join(name);
    if !path.symlink_metadata().ok()?.is_file() {
        return None;
    }
    Some((fs::read(path).ok()?, mime))
}
fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let home = env::args_os().nth(1).ok_or("Pass a Codex home directory")?;
    let home = Path::new(&home).canonicalize()?;
    if !home.is_dir() || asset("/").is_none() {
        return Err("Build the viewer and choose a Codex home directory".into());
    }
    rayon::ThreadPoolBuilder::new()
        .num_threads(4)
        .build_global()?;
    let server = Server::http("127.0.0.1:0")?;
    let host = server.server_addr().to_string();
    let origin = format!("http://{host}");
    let mut random = [0u8; 32];
    getrandom::fill(&mut random).map_err(|_| io::Error::other("Randomness unavailable"))?;
    let token = random
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    let mut launch = fs::OpenOptions::new();
    launch.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        launch.mode(0o600);
    }
    let nonce = getrandom::u64().map_err(|_| io::Error::other("Randomness unavailable"))?;
    let link = env::temp_dir().join(format!("codex-viewer-{nonce:016x}.html"));
    writeln!(
        launch.open(&link)?,
        r#"<meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url={origin}/#local={token}">"#
    )?;
    println!(
        "Open file://{} in Chrome. Stop with Ctrl+C.",
        link.display()
    );
    let mut catalog = Catalog::default();
    let grading = Arc::new(AtomicBool::new(false));
    for mut req in server.incoming_requests() {
        let (status, bytes, mime) = if header(&req, "Host") != Some(host.as_str()) {
            (403, Vec::new(), "text/plain")
        } else if req.method() == &Method::Get {
            asset(req.url()).map_or((404, Vec::new(), "text/plain"), |(bytes, mime)| {
                (200, bytes, mime)
            })
        } else if req.method() == &Method::Post
            && req.url() == "/api"
            && header(&req, "Origin") == Some(origin.as_str())
            && header(&req, "X-Viewer-Key") == Some(token.as_str())
            && req.body_length().is_some_and(|n| n <= 8192)
        {
            let mut body = Vec::new();
            let body = req
                .as_reader()
                .take(8192)
                .read_to_end(&mut body)
                .and_then(|_| Ok(serde_json::from_slice::<serde_json::Value>(&body)?));
            match body {
                Ok(body) if body["op"] == "grader" && body["action"] == "run" => {
                    // At most one background grade. Waiting on an optional local
                    // decisions adapter must never stall asset, trace or detail reads.
                    if let Ok(job) = catalog.grade_task(home.clone(), body) {
                        if !grading.swap(true, Ordering::Acquire) {
                            let busy = grading.clone();
                            std::thread::spawn(move || {
                                let result = job();
                                busy.store(false, Ordering::Release);
                                respond(req, json_reply(result));
                            });
                            continue;
                        }
                    }
                    (409, Vec::new(), "text/plain")
                }
                Ok(body) if body["op"] == "grader" => json_reply(catalog.graders(&body)),
                Ok(body) => json_reply(catalog.request(&home, body)),
                Err(_) => (409, Vec::new(), "text/plain"),
            }
        } else {
            (403, Vec::new(), "text/plain")
        };
        respond(req, (status, bytes, mime));
    }
    let _ = fs::remove_file(link);
    Ok(())
}

type Reply = (u16, Vec<u8>, &'static str);

fn json_reply(result: io::Result<Vec<u8>>) -> Reply {
    match result {
        Ok(data) => (200, data, "application/json"),
        Err(_) => (409, Vec::new(), "text/plain"),
    }
}

fn respond(req: Request, (status, bytes, mime): Reply) {
    let mut response = Response::from_data(bytes).with_status_code(status);
    for (name,value) in [
        ("Content-Type",mime),
        ("Cache-Control","no-store"),
        ("X-Content-Type-Options","nosniff"),
        ("Referrer-Policy","no-referrer"),
        ("Cross-Origin-Resource-Policy","same-origin"),
        ("Content-Security-Policy","default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'")
    ]{
        response.add_header(Header::from_bytes(name,value).expect("fixed HTTP header"));
    }
    let _ = req.respond(response);
}
