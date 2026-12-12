use serde_json::{json, Value};
use session_parser::{details::DetailParser, parse_session, scan_metadata, Engine};

// Synthetic transport-shaped bytes, not an encrypted user payload.
const ENCODED_TASK: &str = "gAAAAABqnf6AAAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0-Pw==";

fn record(second: u32, kind: &str, payload: Value) -> String {
    json!({"timestamp":format!("2026-09-07T00:00:{second:02}Z"),"type":kind,"payload":payload})
        .to_string()
        + "\n"
}
fn meta() -> String {
    record(
        0,
        "session_meta",
        json!({"id":"root","cwd":"/synthetic","timestamp":"2026-09-07T00:00:00Z"}),
    )
}
fn start() -> String {
    record(
        1,
        "event_msg",
        json!({"type":"task_started","turn_id":"turn-1"}),
    )
}
fn end() -> String {
    record(
        10,
        "event_msg",
        json!({"type":"task_complete","turn_id":"turn-1"}),
    )
}
fn call(second: u32, id: &str, name: &str, args: Value) -> String {
    record(
        second,
        "response_item",
        json!({"type":"function_call","call_id":id,"name":name,"arguments":args.to_string()}),
    )
}
fn output(second: u32, id: &str, out: Value) -> String {
    record(
        second,
        "response_item",
        json!({"type":"function_call_output","call_id":id,"output":out.to_string()}),
    )
}

#[test]
fn pairs_parallel_calls_by_id_without_fabricating_requests() {
    let input = meta()
        + &start()
        + &call(2, "a", "exec_command", json!({"cmd":"cargo test"}))
        + &call(3, "b", "exec_command", json!({"cmd":"cargo fmt"}))
        + &output(5, "b", json!({"ok":true}))
        + &output(7, "a", json!({"ok":true}))
        + &end();
    let parsed: Value = serde_json::from_str(&parse_session(&input)).unwrap();
    let spans = parsed["spans"].as_array().unwrap();
    let a = spans.iter().find(|s| s["callId"] == "a").unwrap();
    let b = spans.iter().find(|s| s["callId"] == "b").unwrap();
    assert_eq!(
        a["endTime"].as_f64().unwrap() - a["startTime"].as_f64().unwrap(),
        5000.0
    );
    assert_eq!(
        b["endTime"].as_f64().unwrap() - b["startTime"].as_f64().unwrap(),
        2000.0
    );
    assert!(spans
        .iter()
        .filter(|s| s["track"] == "gap")
        .all(|s| s["inferred"] == true));
    assert_eq!(parsed["metadata"]["turnCount"], 1);
}

#[test]
fn metadata_and_trace_discover_uuid_and_path_subagents() {
    let child = "11111111-1111-4111-8111-111111111111";
    let input = meta()
        + &start()
        + &call(
            2,
            "spawn",
            "spawn_agent",
            json!({"task_name":"worker","message":"Validate the streaming parser and nested agents."}),
        )
        + &output(3, "spawn", json!({"task_name":"/root/worker"}))
        + &record(
            3,
            "event_msg",
            json!({"type":"sub_agent_activity","agent_thread_id":child,"agent_path":"/root/worker","kind":"started"}),
        )
        + &call(
            4,
            "send",
            "send_message",
            json!({"target":"/root/worker","message":"synthetic"}),
        )
        + &output(5, "send", json!({}))
        + &end();
    let parsed: Value = serde_json::from_str(&parse_session(&input)).unwrap();
    let metadata: Value = serde_json::from_str(&scan_metadata(&input)).unwrap();
    assert_eq!(metadata["childIds"], json!([child]));
    assert_eq!(parsed["metadata"], metadata);
    assert!(parsed["agentOperations"]
        .as_array()
        .unwrap()
        .iter()
        .all(|op| op["targetIds"] == json!([child])));
    assert_eq!(
        parsed["agentOperations"]
            .as_array()
            .unwrap()
            .iter()
            .find(|op| op["kind"] == "spawn")
            .unwrap()["description"],
        "Validate the streaming parser and nested agents."
    );
}

#[test]
fn classic_spawn_output_is_indexed_without_building_spans() {
    let child = "22222222-2222-4222-8222-222222222222";
    let input = meta()
        + &call(
            1,
            "spawn",
            "spawn_agent",
            json!({"message":"Synthetic task"}),
        )
        + &output(2, "spawn", json!({"agent_id":child}));
    let metadata: Value = serde_json::from_str(&scan_metadata(&input)).unwrap();
    assert_eq!(metadata["childIds"], json!([child]));
}

#[test]
fn inherited_parent_records_are_excluded_by_ordinal() {
    let input=json!({"timestamp":"2026-09-07T00:00:00Z","ordinal":0,"type":"session_meta","payload":{"id":"child","parent_thread_id":"root","agent_path":"/root/worker","subagent_history_start_ordinal":10}}).to_string()+"\n"+&json!({"timestamp":"2026-09-07T00:00:01Z","ordinal":2,"type":"event_msg","payload":{"type":"task_started","turn_id":"inherited"}}).to_string()+"\n"+&json!({"timestamp":"2026-09-07T00:00:03Z","ordinal":10,"type":"event_msg","payload":{"type":"task_started","turn_id":"own"}}).to_string()+"\n";
    let parsed: Value = serde_json::from_str(&parse_session(&input)).unwrap();
    assert_eq!(parsed["turns"].as_array().unwrap().len(), 1);
    assert_eq!(parsed["turns"][0]["id"], "own");
    assert_eq!(parsed["metadata"]["agentPath"], "/root/worker");
}

#[test]
fn rich_nested_item_has_exact_times_and_skill_track() {
    let input = meta()
        + &start()
        + &record(
            8,
            "event_msg",
            json!({"type":"item_completed","turn_id":"turn-1","started_at_ms":1788739202100u64,"completed_at_ms":1788739202400u64,"item":{"type":"CommandExecution","id":"nested","command":["cat","SKILL.md"],"exit_code":0,"aggregated_output":"synthetic instructions"}}),
        )
        + &end();
    let parsed: Value = serde_json::from_str(&parse_session(&input)).unwrap();
    let span = parsed["spans"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["callId"] == "nested")
        .unwrap();
    assert_eq!(span["track"], "skills");
    assert_eq!(
        span["endTime"].as_f64().unwrap() - span["startTime"].as_f64().unwrap(),
        300.0
    );
    assert_eq!(span["inferred"], false);
}

#[test]
fn incremental_chunks_match_whole_parse_and_tolerate_truncated_record() {
    let input = meta()
        + &start()
        + &call(2, "a", "exec_command", json!({"cmd":"echo café"}))
        + &end()
        + "{\"truncated\":";
    let mut engine = Engine::new(false);
    for character in input.chars() {
        engine.push(&character.to_string());
    }
    let chunked = serde_json::to_value(engine.finish()).unwrap();
    let whole: Value = serde_json::from_str(&parse_session(&input)).unwrap();
    assert_eq!(chunked, whole);
    assert_eq!(chunked["metadata"]["malformedLines"], 1);
    let span = chunked["spans"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["callId"] == "a")
        .unwrap();
    assert_eq!(span["status"], "incomplete");
}

#[test]
fn unknown_events_do_not_break_metadata_and_latest_model_wins() {
    let input = meta()
        + &start()
        + &record(2, "turn_context", json!({"model":"gpt-5"}))
        + &record(
            3,
            "event_msg",
            json!({"type":"future_event","something":true}),
        )
        + &record(4, "turn_context", json!({"model":"gpt-6"}))
        + &end();
    let parsed: Value = serde_json::from_str(&parse_session(&input)).unwrap();
    assert_eq!(parsed["metadata"]["model"], "gpt-6");
    assert_eq!(parsed["metadata"]["malformedLines"], 0);
}

#[test]
fn giant_lines_are_skipped_without_losing_following_records() {
    let mut engine = Engine::new(false);
    engine.push(&meta());
    for _ in 0..9 {
        engine.push(&"x".repeat(1024 * 1024));
    }
    engine.push("\n");
    engine.push(&start());
    engine.push(&end());
    let parsed = engine.finish();
    assert_eq!(parsed.metadata.turn_count, 1);
    assert!(parsed.warnings.iter().any(|w| w.contains("8 MiB")));
}

#[test]
fn duplicated_item_completion_does_not_duplicate_tool_span() {
    let completed = record(
        7,
        "event_msg",
        json!({"type":"item_completed","turn_id":"turn-1","started_at_ms":1788739202000u64,"completed_at_ms":1788739207000u64,"item":{"type":"CommandExecution","id":"call","command":["echo","hello"],"exit_code":0}}),
    );
    let input = meta()
        + &start()
        + &call(2, "call", "exec_command", json!({"cmd":"echo hello"}))
        + &completed
        + &output(7, "call", json!({"ok":true}))
        + &end();
    let parsed: Value = serde_json::from_str(&parse_session(&input)).unwrap();
    assert_eq!(
        parsed["spans"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|s| s["callId"] == "call")
            .count(),
        1
    );
}

#[test]
fn oldest_unwrapped_rollouts_are_valid_but_have_unknown_durations() {
    let input=json!({"id":"old","timestamp":"2025-01-01T00:00:00Z","instructions":"synthetic"}).to_string()+"\n"+&json!({"record_type":"model_input"}).to_string()+"\n"+&json!({"type":"message","role":"user","content":[{"type":"input_text","text":"A synthetic legacy task"}]}).to_string()+"\n"+&json!({"type":"function_call","call_id":"old-call","name":"exec_command","arguments":"{}"}).to_string()+"\n";
    let parsed: Value = serde_json::from_str(&parse_session(&input)).unwrap();
    assert_eq!(parsed["metadata"]["malformedLines"], 0);
    assert_eq!(parsed["metadata"]["id"], "old");
    assert_eq!(parsed["metadata"]["turnCount"], 1);
    assert!(parsed["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .any(|w| w.as_str().unwrap().contains("no per-record timestamps")));
    let span = parsed["spans"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["callId"] == "old-call")
        .unwrap();
    assert_eq!(span["startTime"], span["endTime"]);
}

#[test]
fn failed_rich_command_survives_later_output_and_settings_update_model() {
    let input = meta()
        + &start()
        + &call(2, "call", "exec_command", json!({"cmd":"false"}))
        + &record(
            3,
            "event_msg",
            json!({"type":"item_completed","turn_id":"turn-1","started_at_ms":1788739202000u64,"completed_at_ms":1788739203000u64,"item":{"type":"CommandExecution","id":"call","command":["false"],"exit_code":1,"status":"failed"}}),
        )
        + &output(3, "call", json!({"output":"failure"}))
        + &record(
            4,
            "event_msg",
            json!({"type":"thread_settings_applied","thread_settings":{"model":"gpt-6"}}),
        )
        + &end();
    let parsed: Value = serde_json::from_str(&parse_session(&input)).unwrap();
    let span = parsed["spans"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["callId"] == "call")
        .unwrap();
    assert_eq!(span["status"], "error");
    assert_eq!(parsed["metadata"]["model"], "gpt-6");
}

#[test]
fn structured_output_error_and_unicode_detail_cap() {
    let input = meta()
        + &start()
        + &call(2, "call", "exec_command", json!({"cmd":"é".repeat(10000)}))
        + &output(3, "call", json!({"exit_code":2}))
        + &end();
    let parsed: Value = serde_json::from_str(&parse_session(&input)).unwrap();
    let span = parsed["spans"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["callId"] == "call")
        .unwrap();
    assert_eq!(span["status"], "error");
    assert!(span["code"].as_str().unwrap().len() < 16500);
}

#[test]
fn first_metadata_owns_identity_despite_copied_ancestor_history() {
    let input = meta()
        + &record(
            1,
            "session_meta",
            json!({"id":"ancestor","agent_path":"/root/ancestor"}),
        )
        + &start()
        + &call(2, "call", "exec_command", json!({"cmd":"echo identity"}))
        + &end();
    let parsed: Value = serde_json::from_str(&parse_session(&input)).unwrap();
    assert_eq!(parsed["metadata"]["id"], "root");
    assert!(parsed["spans"]
        .as_array()
        .unwrap()
        .iter()
        .all(|s| s["sessionId"] == "root"));
}

#[test]
fn giant_output_keeps_envelope_status_and_timing_with_bounded_strings() {
    let input = meta()
        + &start()
        + &call(
            2,
            "huge",
            "exec_command",
            json!({"cmd":"generate synthetic output"}),
        )
        + &record(
            8,
            "response_item",
            json!({"type":"function_call_output","call_id":"huge","output":{"isError":true,"text":"x".repeat(9*1024*1024)}}),
        )
        + &end();
    let mut engine = Engine::new(false);
    for chunk in input.as_bytes().chunks(7777) {
        engine.push(std::str::from_utf8(chunk).unwrap());
    }
    let parsed = engine.finish();
    assert_eq!(parsed.metadata.malformed_lines, 0);
    assert_eq!(parsed.metadata.oversized_lines, 0);
    assert_eq!(parsed.metadata.elided_strings, 1);
    assert!(parsed.metadata.elided_bytes > 8 * 1024 * 1024);
    let span = parsed
        .spans
        .iter()
        .find(|s| s.call_id.as_deref() == Some("huge"))
        .unwrap();
    assert_eq!(span.status, "error");
    assert_eq!(span.end_time - span.start_time, 6000.0);
}

#[test]
fn elision_preserves_split_escaped_quotes_unicode_and_surrogate_pairs() {
    for prefix in [65522, 65527, 65530, 65533, 65536] {
        let text = format!(
            "{}\\uD83D\\uDE00\\\"\\\\{}",
            "x".repeat(prefix),
            "é".repeat(100)
        );
        let line=format!("{{\"timestamp\":\"2026-09-07T00:00:02Z\",\"type\":\"response_item\",\"payload\":{{\"type\":\"function_call_output\",\"call_id\":\"c\",\"output\":\"{text}\"}}}}\n");
        let input = meta() + &call(1, "c", "exec_command", json!({})) + &line;
        let mut engine = Engine::new(false);
        for ch in input.chars() {
            engine.push(&ch.to_string());
        }
        let parsed = engine.finish();
        assert_eq!(parsed.metadata.malformed_lines, 0, "prefix {prefix}");
        assert_eq!(parsed.metadata.elided_strings, 1);
    }
}

#[test]
fn code_wrappers_extract_source_and_legacy_exit_headers_are_failures() {
    let input = meta()
        + &call(
            1,
            "code",
            "functions.exec",
            json!({"code":"const results = await Promise.all([]);"}),
        )
        + &record(
            2,
            "response_item",
            json!({"type":"function_call_output","call_id":"code","output":"Wall time: 1 s\nProcess exited with code 2\nFinal output:\nsynthetic"}),
        );
    let parsed: Value = serde_json::from_str(&parse_session(&input)).unwrap();
    let span = parsed["spans"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["callId"] == "code")
        .unwrap();
    assert_eq!(span["status"], "error");
    assert_eq!(span["language"], "javascript");
    assert_eq!(span["code"], "const results = await Promise.all([]);");
}

#[test]
fn stdout_failure_words_do_not_override_successful_exit_header() {
    let input = meta()
        + &call(1, "shell", "exec_command", json!({"cmd":"cat example-log"}))
        + &record(
            2,
            "response_item",
            json!({"type":"function_call_output","call_id":"shell","output":"Exit code: 0\nOutput:\nProcess exited with code 1"}),
        );
    let parsed: Value = serde_json::from_str(&parse_session(&input)).unwrap();
    assert_eq!(parsed["spans"][0]["status"], "complete");
}

#[test]
fn child_task_description_comes_from_initial_inter_agent_message() {
    let body = "Validate local session loading across multiple nested agents.";
    for message in [
        body.to_owned(),
        format!("Message Type: NEW_TASK\nTask name: /root/worker\nSender: /root\nPayload:\n{body}"),
    ] {
        let input = record(
            0,
            "session_meta",
            json!({"id":"child","parent_thread_id":"root","agent_path":"/root/worker"}),
        ) + &start()
            + &record(
                2,
                "response_item",
                json!({"type":"agent_message","author":"/root","recipient":"/root/worker","content":[{"type":"input_text","text":message}]}),
            );
        let metadata: Value = serde_json::from_str(&scan_metadata(&input)).unwrap();
        assert_eq!(
            metadata["agentDescription"],
            "Validate local session loading across multiple nested agents."
        );
        let parsed: Value = serde_json::from_str(&parse_session(&input)).unwrap();
        assert_eq!(parsed["turns"][0]["prompt"], message);
        assert_eq!(parsed["turns"][0]["title"], body);
        assert_eq!(metadata["title"], body);
    }
}

#[test]
fn encoded_agent_operation_payloads_are_not_brief_goals() {
    for (message, opaque) in [
        (ENCODED_TASK.to_owned(), true),
        (
            "gAAAA is ordinary prose describing a token prefix.".into(),
            false,
        ),
        (format!("Please inspect this token: {ENCODED_TASK}"), false),
        (format!("gAAAA{}", "A".repeat(95)), false),
        (
            format!("{}?", &ENCODED_TASK[..ENCODED_TASK.len() - 1]),
            false,
        ),
    ] {
        let arguments = json!({"task_name":"worker","message":message});
        let input = meta() + &start() + &call(2, "spawn", "spawn_agent", arguments.clone());
        let parsed: Value = serde_json::from_str(&parse_session(&input)).unwrap();
        let description = &parsed["agentOperations"][0]["description"];
        if opaque {
            assert!(description.is_null());
        } else {
            assert_eq!(description, &message);
        }
        let span = parsed["spans"]
            .as_array()
            .unwrap()
            .iter()
            .find(|span| span["callId"] == "spawn")
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(span["args"].as_str().unwrap()).unwrap(),
            arguments
        );
        let mut details = DetailParser::new("{\"sourceLine\":3}").unwrap();
        details.push(&input);
        let page: Value = serde_json::from_str(&details.finish()).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(page["args"].as_str().unwrap()).unwrap(),
            arguments
        );
    }
}

#[test]
fn encrypted_child_content_uses_identity_title_without_blocking_plaintext() {
    let header =
        "Message Type: NEW_TASK\nTask name: /root/verification_review\nSender: /root\nPayload:\n";
    for (path, nickname, expected) in [
        (
            Some("/root/verification_review"),
            Some("Carver"),
            "verification review",
        ),
        (None, Some("Carver"), "Carver"),
        (None, None, "Untitled session"),
    ] {
        let input = record(
            0,
            "session_meta",
            json!({"id":"child","parent_thread_id":"root","agent_path":path,"agent_nickname":nickname}),
        ) + &start()
            + &record(
                2,
                "response_item",
                json!({"type":"agent_message","author":"/root","content":[
                    {"type":"input_text","text":header},
                    {"type":"encrypted_content","encrypted_content":"opaque-body-with-no-guessable-shape"}
                ]}),
            );
        let parsed: Value = serde_json::from_str(&parse_session(&input)).unwrap();
        let metadata: Value = serde_json::from_str(&scan_metadata(&input)).unwrap();
        assert_eq!(metadata, parsed["metadata"]);
        assert_eq!(metadata["title"], expected);
        assert!(metadata["agentDescription"].is_null());
        assert_eq!(parsed["turns"][0]["prompt"], header);

        let body = "Validate the complete streaming parser.";
        let with_plaintext = input
            + &record(
                3,
                "response_item",
                json!({"type":"agent_message","author":"/root","content":[{"type":"input_text","text":body}]}),
            );
        let metadata: Value = serde_json::from_str(&scan_metadata(&with_plaintext)).unwrap();
        assert_eq!(metadata["title"], body);
        assert_eq!(metadata["agentDescription"], body);
    }
}

#[test]
fn generated_auto_review_label_keeps_original_prompt() {
    let prompt = "The following is the Codex agent history whose request action you are assessing.\nSynthetic original history.";
    for model in ["codex-auto-review", "ordinary-model"] {
        let input = meta()
            + &record(0, "turn_context", json!({"model":model}))
            + &start()
            + &record(
                2,
                "event_msg",
                json!({"type":"user_message","message":prompt}),
            );
        let parsed: Value = serde_json::from_str(&parse_session(&input)).unwrap();
        assert_eq!(parsed["turns"][0]["prompt"], prompt);
        assert_eq!(
            parsed["metadata"]["title"],
            if model == "codex-auto-review" {
                "Review tool request".to_owned()
            } else {
                prompt.replace('\n', " ")
            }
        );
    }
}
#[test]
fn code_cell_wait_is_not_an_agent_operation() {
    let input = meta()
        + &call(
            1,
            "cell-resume",
            "wait",
            json!({"cell_id":"cell-1","yield_time_ms":1000}),
        );
    let parsed: Value = serde_json::from_str(&parse_session(&input)).unwrap();
    assert_eq!(parsed["spans"][0]["track"], "code");
    assert!(parsed["agentOperations"].as_array().unwrap().is_empty());
}

#[test]
fn missing_completion_stops_at_own_activity_not_later_turns_or_settings() {
    let input = meta()
        + &start()
        + &call(2, "command", "exec_command", json!({"cmd":"true"}))
        + &output(5, "command", json!({"exit_code":0}))
        + &record(6, "event_msg", json!({"type":"token_count"}))
        + &record(20, "event_msg", json!({"type":"thread_settings_applied"}))
        + &record(21, "event_msg", json!({"type":"task_started","turn_id":"next"}))
        + &record(22, "event_msg", json!({"type":"task_complete","turn_id":"next"}))
        + &json!({"timestamp":"2026-09-08T00:00:00Z","type":"event_msg","payload":{"type":"thread_settings_applied"}}).to_string();
    let parsed: Value = serde_json::from_str(&parse_session(&input)).unwrap();
    let first = &parsed["turns"][0];
    assert_eq!(
        first["endTime"].as_f64().unwrap() - first["startTime"].as_f64().unwrap(),
        5000.0
    );
    assert_eq!(first["status"], "incomplete");
    assert!(parsed["spans"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|span| span["turnId"] == "turn-1")
        .all(|span| span["endTime"].as_f64().unwrap() <= first["endTime"].as_f64().unwrap()));
    assert_eq!(
        parsed["metadata"],
        serde_json::from_str::<Value>(&scan_metadata(&input)).unwrap()
    );
}

#[test]
fn late_completion_preserves_the_new_active_turn_and_explicit_overlap() {
    let input = meta()
        + &start()
        + &record(
            2,
            "event_msg",
            json!({"type":"task_started","turn_id":"next"}),
        )
        + &record(
            3,
            "event_msg",
            json!({"type":"task_complete","turn_id":"turn-1"}),
        )
        + &call(4, "next-call", "exec_command", json!({"cmd":"true"}))
        + &output(5, "next-call", json!({"exit_code":0}))
        + &record(
            6,
            "event_msg",
            json!({"type":"task_complete","turn_id":"next"}),
        );
    let parsed: Value = serde_json::from_str(&parse_session(&input)).unwrap();
    let call = parsed["spans"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["callId"] == "next-call")
        .unwrap();
    assert_eq!(call["turnId"], "next");
    assert!(
        parsed["turns"][0]["endTime"].as_f64().unwrap()
            > parsed["turns"][1]["startTime"].as_f64().unwrap()
    );
    assert_eq!(parsed["turns"][0]["status"], "complete");
}

#[test]
fn compaction_uses_recorded_elapsed_time_and_keeps_the_commit_marker_instant() {
    let input = meta()
        + &start()
        + &record(
            5,
            "event_msg",
            json!({"type":"item_completed", "turn_id":"turn-1", "started_at_ms":1788739202000u64, "completed_at_ms":1788739372000u64, "item":{"type":"ContextCompaction","id":"compact"}}),
        )
        + &record(6, "compacted", json!({"replacement_history":[]}));
    let parsed: Value = serde_json::from_str(&parse_session(&input)).unwrap();
    let spans = parsed["spans"].as_array().unwrap();
    let operation = spans
        .iter()
        .find(|span| span["callId"] == "compact")
        .unwrap();
    assert_eq!(
        operation["endTime"].as_f64().unwrap() - operation["startTime"].as_f64().unwrap(),
        170_000.0
    );
    let marker = spans
        .iter()
        .find(|span| span["name"] == "Context compacted")
        .unwrap();
    assert_eq!(marker["startTime"], marker["endTime"]);
}

#[test]
fn response_accounting_never_becomes_a_request_interval() {
    let input = meta()
        + &start()
        + &record(
            2,
            "event_msg",
            json!({"type":"token_count","info":{"last_token_usage":{"input_tokens":41}}}),
        )
        + &record(
            4,
            "token_usage_record",
            json!({"thread_id":"root","turn_id":"turn-1","response_id":"resp","usage":{"input_tokens":43,"output_tokens":22,"reasoning_output_tokens":12,"cached_input_tokens":2}}),
        )
        + &record(
            5,
            "compacted",
            json!({"compaction_response_id":"resp","replacement_history":[{"type":"function_call","name":"ignored"}]}),
        )
        + &record(
            6,
            "event_msg",
            json!({"type":"task_complete","turn_id":"turn-1","duration_ms":4931,"time_to_first_token_ms":241}),
        );
    let parsed: session_parser::ParsedSession =
        serde_json::from_str(&parse_session(&input)).unwrap();
    assert_eq!(parsed.turns[0].first_token_ms, Some(241));
    assert_eq!(parsed.turns[0].duration_ms, Some(4931));
    let points: Vec<_> = parsed.spans.iter().filter(|s| s.usage.is_some()).collect();
    assert_eq!(points.len(), 1);
    assert_eq!(points[0].name, "Compaction usage");
    assert_eq!(points[0].start_time, points[0].end_time);
    assert_eq!(points[0].usage.as_ref().unwrap().reasoning, Some(12));
    assert!(parsed
        .spans
        .iter()
        .all(|s| s.track != "inference" && s.name != "ignored"));
    assert!(parsed
        .spans
        .iter()
        .any(|s| s.track == "gap" && s.source_line.is_none()));
}

#[test]
fn each_output_phase_has_a_track_and_shared_ids_do_not_duplicate_messages() {
    let raw = record(
        2,
        "response_item",
        json!({"id":"same","type":"message","role":"assistant","phase":"commentary","content":[{"text":"Checking…"}]}),
    );
    let rich = record(
        3,
        "event_msg",
        json!({"type":"item_completed","item":{"type":"AgentMessage","id":"same","phase":"commentary","content":[{"text":"Checking…"}]}}),
    );
    for pair in [raw.clone() + &rich, rich + &raw] {
        let input = meta()
            + &start()
            + &record(
                1,
                "event_msg",
                json!({"type":"user_message","message":"Review 🧭"}),
            )
            + &pair
            + &record(
                4,
                "event_msg",
                json!({"type":"agent_message","message":"Ready","phase":"final_answer"}),
            )
            + &end();
        let mut p = Engine::new(false);
        for byte in input.as_bytes().chunks(1) {
            p.push_bytes(byte)
        }
        let trace = p.finish();
        for track in ["messages", "commentary", "final"] {
            assert_eq!(trace.spans.iter().filter(|s| s.track == track).count(), 1);
        }
        assert_eq!(trace.turns[0].prompt, "Review 🧭");
        assert_eq!(trace.log_entries.len(), 3);
    }
}

#[test]
fn measured_tool_failure_survives_both_result_encodings() {
    let input = meta()
        + &start()
        + &call(2, "task", "exec_command", json!({"cmd":"example"}))
        + &record(
            5,
            "event_msg",
            json!({"type":"item_completed","started_at_ms":1788739202500i64,"completed_at_ms":1788739203900i64,"item":{"type":"CommandExecution","id":"task","exit_code":2,"stderr":"fixture","duration":{"secs":1,"nanos":250000000}}}),
        )
        + &output(7, "task", json!({"ok":true}))
        + &record(
            8,
            "event_msg",
            json!({"type":"item_completed","item":{"type":"FunctionCallOutput","id":"task","output":"later"}}),
        )
        + &end();
    let mut p = Engine::new(false);
    p.push(&input);
    let span = p
        .finish()
        .spans
        .iter()
        .find(|s| s.call_id.as_deref() == Some("task"))
        .unwrap();
    assert_eq!(span.end_time - span.start_time, 1400.);
    assert_eq!(span.status, "error");
    assert_eq!(span.output.as_deref(), Some("fixture"));
    assert_eq!(span.elapsed_ms, Some(1250.));
    assert_eq!(span.timing_line, Some(4));
}

#[test]
fn buffered_turn_and_partial_tail_use_separate_clocks() {
    let input = meta()
        + &record(
            5,
            "event_msg",
            json!({"type":"task_started","turn_id":"t","started_at":1788739201}),
        )
        + &record(
            7,
            "event_msg",
            json!({"type":"task_complete","turn_id":"t","completed_at":1788739203,"error":{"message":"fixture"}}),
        )
        + &record(8, "event_msg", json!({"type":"task_started","turn_id":"u"}))
        + "{\"type\":";
    let mut p = Engine::new(false);
    p.push_bytes(input.as_bytes());
    let parsed = p.finish();
    assert_eq!(parsed.turns[0].status, "error");
    assert_eq!(parsed.turns[0].end_time - parsed.turns[0].start_time, 2000.);
    assert_eq!(parsed.turns[1].status, "running");
    assert_eq!(parsed.metadata.malformed_lines, 1);
}

#[test]
fn code_cells_keep_recorded_actions_but_leave_ambiguous_parentage_open() {
    let action = |n: u32, id: &str| {
        record(
            n,
            "event_msg",
            json!({"type":"item_completed","turn_id":"turn-1","started_at_ms":1788739200000_i64 + 1000*i64::from(n)-500,"completed_at_ms":1788739200000_i64 + 1000*i64::from(n),"item":{"id":id,"type":"CommandExecution","command":"cargo test","status":"completed","exitCode":0}}),
        )
    };
    let input = meta()
        + &start()
        + &call(
            2,
            "one",
            "functions.exec",
            json!({"code":"if(false) tools.never_called()"}),
        )
        + &action(3, "exec-11111111-1111-4111-8111-111111111111")
        + &action(4, "unrelated")
        + &call(5, "two", "functions.exec", json!({"code":"parallel()"}))
        + &action(6, "exec-22222222-2222-4222-8222-222222222222")
        + &output(7, "two", json!("done"))
        + &output(8, "one", json!("done"))
        + &action(9, "exec-33333333-3333-4333-8333-333333333333")
        + &end();
    let session: Value = serde_json::from_str(&parse_session(&input)).unwrap();
    let spans = session["spans"].as_array().unwrap();
    let commands: Vec<_> = spans.iter().filter(|s| s["track"] == "shell").collect();
    assert_eq!(commands.len(), 4);
    let wrapper = spans.iter().find(|s| s["callId"] == "one").unwrap();
    assert_eq!(commands[0]["cellWindow"], wrapper["id"]);
    assert!(commands[1..].iter().all(|s| s["cellWindow"].is_null()));
    assert!(!spans.iter().any(|s| s["name"] == "never_called"));
}

#[test]
fn unified_exec_return_and_poll_do_not_fabricate_process_duration() {
    let input=meta()+&start()
      +&call(2,"launch","functions.exec_command",json!({"cmd":"cargo test","yield_time_ms":1}))
      +&output(3,"launch",json!("Chunk ID: abc\nWall time: 0.0500 seconds\nProcess running with session ID 37\nOutput:\nProcess exited with code 1"))
      +&call(7,"poll","functions.write_stdin",json!({"session_id":37,"chars":""}))
      +&output(8,"poll",json!("Wall time: 0.2000 seconds\nProcess exited with code 1\nOutput:\nProcess running with session ID 81"))
      +&end();
    let parsed: Value = serde_json::from_str(&parse_session(&input)).unwrap();
    let spans = parsed["spans"].as_array().unwrap();
    let find = |id: &str| spans.iter().find(|s| s["callId"] == id).unwrap();
    assert_eq!(find("launch")["status"], "complete");
    assert_eq!(find("launch")["processState"], "running at return");
    assert_eq!(find("launch")["processId"], "37");
    assert_eq!(find("poll")["processId"], "37");
    assert_eq!(find("poll")["status"], "error");
    assert_eq!(find("poll")["processState"], "exited");
    assert!(spans.iter().any(|s| s["track"] == "gap"
        && s["startTime"] == find("launch")["endTime"]
        && s["endTime"] == find("poll")["startTime"]));
}

#[test]
fn checkpoint_keeps_message_and_identifiers_without_attributing_previous_usage() {
    let previous = json!({"thread_id":"root","turn_id":"turn-1","response_id":"old","usage":{"reasoning_output_tokens":210}});
    let input = meta()
        + &start()
        + &record(2, "token_usage_record", previous.clone())
        + &record(
            3,
            "compacted",
            json!({"message":"Checkpoint","window_number":2,"compaction_response_id":"new","latest_token_usage_record":previous,"replacement_history":[{"type":"reasoning","summary":[{"type":"summary_text","text":"ignore"}]}]}),
        )
        + &record(
            4,
            "token_usage_record",
            json!({"thread_id":"other","response_id":"new","usage":{"reasoning_output_tokens":150}}),
        )
        + &end();
    let parsed: session_parser::ParsedSession =
        serde_json::from_str(&parse_session(&input)).unwrap();
    let marker = parsed.spans.iter().find(|s| s.track == "context").unwrap();
    assert_eq!(marker.output.as_deref(), Some("Checkpoint"));
    assert_eq!(marker.compaction_response_id.as_deref(), Some("new"));
    assert_eq!(marker.window_number, Some(2));
    assert_eq!(marker.start_time, marker.end_time);
    assert_eq!(
        parsed.spans.iter().filter(|s| s.track == "usage").count(),
        1
    );
    assert!(parsed
        .spans
        .iter()
        .all(|s| s.name != "Compaction usage" && s.track != "inference"));
}

#[test]
fn legacy_and_response_summaries_are_recorded_instants_and_opaque_items_stay_hidden() {
    let input = meta()
        + &start()
        + &record(
            2,
            "event_msg",
            json!({"type":"agent_reasoning","text":"First summary"}),
        )
        + &record(
            3,
            "event_msg",
            json!({"type":"agent_reasoning_raw_content","text":"Recorded text"}),
        )
        + &record(
            4,
            "response_item",
            json!({"type":"reasoning","summary":[{"type":"summary_text","text":"Part A"},{"type":"summary_text","text":"Part B"}],"encrypted_content":"opaque"}),
        )
        + &record(
            5,
            "response_item",
            json!({"type":"reasoning","summary":[],"encrypted_content":"opaque"}),
        )
        + &record(
            6,
            "response_item",
            json!({"type":"compaction","encrypted_content":"opaque"}),
        )
        + &end();
    let parsed: Value = serde_json::from_str(&parse_session(&input)).unwrap();
    let spans: Vec<_> = parsed["spans"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|s| s["track"] == "inference")
        .collect();
    assert_eq!(spans.len(), 3);
    assert!(spans.iter().all(|s| s["startTime"] == s["endTime"]));
    assert_eq!(spans[2]["output"], "Part A\nPart B");
    assert_eq!(
        parsed["logEntries"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|e| e["title"] == "Reasoning")
            .count(),
        3
    );
    assert!(!parsed.to_string().contains("opaque"));
}

#[test]
fn rich_reasoning_controls_timing_independent_of_record_order() {
    let raw = record(
        2,
        "response_item",
        json!({"type":"reasoning","id":"r","summary":[{"type":"summary_text","text":"Summary"}]}),
    );
    let rich = record(
        5,
        "event_msg",
        json!({"type":"item_completed","turn_id":"turn-1","completed_at_ms":1788739204000u64,"item":{"type":"Reasoning","id":"r","summary_text":[]}}),
    );
    for pair in [raw.clone() + &rich, rich + &raw] {
        let input = meta() + &start() + &pair + &end();
        let parsed: session_parser::ParsedSession =
            serde_json::from_str(&parse_session(&input)).unwrap();
        let spans: Vec<_> = parsed
            .spans
            .iter()
            .filter(|s| s.track == "inference")
            .collect();
        assert_eq!(spans.len(), 1);
        assert_eq!(spans[0].start_time, 1788739204000.);
        assert_eq!(spans[0].end_time, spans[0].start_time);
        assert_eq!(spans[0].output.as_deref(), Some("Summary"));
    }
}

#[test]
fn review_demo_distinguishes_compaction_lifecycle_checkpoint_and_usage() {
    let input = include_str!("../../../public/demo/demo-review.jsonl");
    let parsed: session_parser::ParsedSession =
        serde_json::from_str(&parse_session(input)).unwrap();
    let find = |name: &str| parsed.spans.iter().find(|s| s.name == name).unwrap();
    let lifecycle = find("Compaction");
    let checkpoint = find("Context compacted");
    let usage = find("Compaction usage");
    assert_eq!(lifecycle.track, "context");
    assert_eq!(lifecycle.end_time - lifecycle.start_time, 2000.);
    assert!(lifecycle.start_time < usage.start_time && usage.start_time < checkpoint.start_time);
    assert!(checkpoint.start_time < lifecycle.end_time);
    assert_eq!(checkpoint.start_time, checkpoint.end_time);
    assert_eq!(usage.start_time, usage.end_time);
    let accounting = usage.usage.as_ref().unwrap();
    assert_eq!(accounting.reasoning, Some(36));
    assert_eq!(
        Some(&accounting.response),
        checkpoint.compaction_response_id.as_ref()
    );
    assert!(find("Reasoning").end_time < lifecycle.start_time);
}
