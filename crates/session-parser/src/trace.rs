//! Compile physical observations into intervals, points and explicit holes.
//! A token accounting record identifies a response. It has no start clock.
use super::*;
use std::collections::HashSet;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub response: String,
    pub model: Option<String>,
    pub input: Option<u64>,
    pub cached: Option<u64>,
    pub output: Option<u64>,
    pub reasoning: Option<u64>,
}

// Turn anchors use whole Unix seconds. Keep the writer's subsecond
// resolution only if the lifecycle and observation are in the same bucket.
pub(super) fn anchor(record: &Value, key: &str, observed: f64) -> f64 {
    match record[key].as_u64() {
        Some(seconds)
            if seconds > 0
                && seconds < 8_640_000_000_000
                && (observed / 1000.).floor() != seconds as f64 =>
        {
            seconds as f64 * 1000.
        }
        _ => observed,
    }
}

impl Engine {
    pub(super) fn usage(&mut self, record: &Value, time: f64) {
        let Some(response) = opt(record, "response_id") else {
            return;
        };
        if opt(record, "thread_id").is_some_and(|id| id != self.parsed.metadata.id) {
            return;
        }
        let tokens = &record["usage"];
        self.add(Span {
            name: "Response usage".into(),
            track: "usage".into(),
            turn_id: opt(record, "turn_id"),
            start_time: time,
            end_time: time,
            status: "recorded".into(),
            usage: Some(Usage {
                response,
                model: opt(record, "model"),
                input: tokens["input_tokens"].as_u64(),
                cached: tokens["cached_input_tokens"].as_u64(),
                output: tokens["output_tokens"].as_u64(),
                reasoning: tokens["reasoning_output_tokens"].as_u64(),
            }),
            ..Default::default()
        });
    }

    pub(super) fn close_turn(&mut self, record: &Value, time: f64) {
        let previous = self.active_turn;
        let index = match opt(record, "turn_id") {
            Some(id) => self.ensure_turn(&id, time),
            None => match previous {
                Some(i) => i,
                None => return,
            },
        };
        let turn = &mut self.parsed.turns[index];
        turn.start_time = anchor(record, "started_at", turn.start_time);
        turn.end_time = anchor(record, "completed_at", time).max(turn.start_time);
        self.parsed.metadata.start_time = self.parsed.metadata.start_time.min(turn.start_time);
        self.parsed.metadata.end_time = self.parsed.metadata.end_time.max(turn.end_time);
        turn.status = if !record["error"].is_null() {
            "error"
        } else if s(record, "type") == "turn_aborted" {
            "aborted"
        } else {
            "complete"
        }
        .into();
        turn.duration_ms = record["duration_ms"].as_u64();
        turn.first_token_ms = record["time_to_first_token_ms"].as_u64();
        turn.terminal_line = Some(self.line_number);
        self.active_turn = previous.filter(|&i| i != index);
    }

    pub(super) fn project(&mut self) {
        let mut intervals: HashMap<String, Vec<(f64, f64)>> = HashMap::new();
        let mut responses = HashSet::new();
        for span in &mut self.parsed.spans {
            if span.track == "messages" {
                span.track = match span.name.as_str() {
                    "User message" => "messages",
                    "Commentary" => "commentary",
                    "Final answer" => "final",
                    _ => "assistant",
                }
                .into();
            }
            if let Some(usage) = &span.usage {
                if self.compactions.contains(&usage.response) {
                    span.name = "Compaction usage".into();
                }
                if !responses.insert(&usage.response) {
                    span.status = "repeated".into();
                }
            }
            if span.end_time > span.start_time
                && !matches!(
                    span.track.as_str(),
                    "messages" | "assistant" | "commentary" | "final" | "system"
                )
            {
                if let Some(id) = &span.turn_id {
                    intervals
                        .entry(id.clone())
                        .or_default()
                        .push((span.start_time, span.end_time));
                }
            }
            let m = &mut self.parsed.metadata;
            if span.start_time > 0.0 {
                m.start_time = m.start_time.min(span.start_time);
            }
            m.end_time = m.end_time.max(span.end_time);
        }
        for i in 0..self.parsed.turns.len() {
            let t = &self.parsed.turns[i];
            let (id, mut cursor, end) = (t.id.clone(), t.start_time, t.end_time);
            self.add(Span {
                track: "turns".into(),
                name: format!("Turn {}", i + 1),
                turn_id: Some(id.clone()),
                start_time: cursor,
                end_time: end,
                status: t.status.clone(),
                source_line: t.source_line,
                ..Default::default()
            });
            let mut windows = intervals.remove(&id).unwrap_or_default();
            windows.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
            windows.push((end, end));
            for (left, right) in windows {
                if cursor >= end {
                    break;
                }
                if left > cursor {
                    self.add(Span {
                        track: "gap".into(),
                        name: "Unattributed".into(),
                        turn_id: Some(id.clone()),
                        start_time: cursor,
                        end_time: left.min(end),
                        status: "unattributed".into(),
                        inferred: true,
                        ..Default::default()
                    });
                }
                cursor = cursor.max(right);
            }
        }
        self.parsed.spans.sort_by(|a, b| {
            a.start_time
                .total_cmp(&b.start_time)
                .then_with(|| a.end_time.total_cmp(&b.end_time))
        });
        cell_windows(&mut self.parsed.spans);
        self.parsed.log_entries = log::derive(&self.parsed);
    }
}

// Codex gives a delegated tool its own exec-UUID, independent of the
// originating call. Only link by time when exactly one wrapper was open
// throughout the action. Never manufacture child calls by parsing JS.
fn cell_windows(spans: &mut [Span]) {
    use std::collections::BTreeSet;
    let mut windows: HashMap<String, BTreeSet<(u64, usize)>> = HashMap::new();
    let mut events = Vec::new();
    for (index, s) in spans.iter().enumerate() {
        if s.turn_id.is_none() {
            continue;
        }
        if s.track == "code" && s.start_time < s.end_time {
            events.push((s.start_time as u64, 0, index));
        } else if s.timing_line.is_some()
            && s.call_id
                .as_deref()
                .and_then(|id| id.strip_prefix("exec-"))
                .is_some_and(is_thread_id)
        {
            events.push((s.start_time as u64, 1, index));
        }
    }
    events.sort_unstable();
    for (start, kind, index) in events {
        let s = &spans[index];
        let active = windows
            .entry(s.turn_id.clone().unwrap_or_default())
            .or_default();
        while active.first().is_some_and(|(end, _)| *end <= start) {
            active.pop_first();
        }
        if kind == 0 {
            active.insert((s.end_time as u64, index));
        } else if active.len() == 1 {
            if let Some(&(_, parent)) = active.first() {
                if s.end_time <= spans[parent].end_time && normalized(&spans[parent].name) != "wait"
                {
                    spans[index].cell_window = Some(spans[parent].id.clone());
                }
            }
        }
    }
}

// Unified exec returns before its process exits. Do not bridge the time
// between the response and a later poll or read markers inside user output.
pub(super) fn process_header(span: &mut Span, text: &str) {
    let mut lines = text.lines().take(8).peekable();
    if lines
        .peek()
        .is_some_and(|line| line.starts_with("Chunk ID: "))
    {
        lines.next();
    }
    if !lines
        .next()
        .is_some_and(|line| line.starts_with("Wall time: "))
    {
        return;
    }
    let Some(header) = lines.next() else { return };
    if !lines.any(|line| line == "Output:") {
        return;
    }
    if let Some(id) = header
        .strip_prefix("Process running with session ID ")
        .and_then(|v| v.parse::<u64>().ok())
    {
        span.process_id = Some(id.to_string());
        span.process_state = Some("running at return".into());
    } else if header
        .strip_prefix("Process exited with code ")
        .is_some_and(|v| v.parse::<i32>().is_ok())
    {
        span.process_state = Some("exited".into());
    }
}
