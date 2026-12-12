//! Independent semantic checks for the synthetic native/WASM snapshots.
//! A snapshot refresh must never silently change the timing contract.
use session_parser::{analysis::analyze, Engine, ParsedSession};

fn family() -> [ParsedSession; 3] {
    [
        include_str!("../../../tests/fixtures/rollouts/sessions/rollout-coordinator.jsonl"),
        include_str!("../../../tests/fixtures/rollouts/archived_sessions/rollout-review.jsonl"),
        include_str!("../../../tests/fixtures/rollouts/sessions/rollout-audit.jsonl"),
    ]
    .map(|input| {
        let mut parser = Engine::new(false);
        for bytes in input.as_bytes().chunks(13) {
            parser.push_bytes(bytes);
        }
        parser.finish().clone()
    })
}

#[test]
fn preserved_clocks_and_summary_points_do_not_create_inference_requests() {
    let [root, _, audit] = family();
    let start = root.metadata.start_time;
    let turn = &root.turns[0];
    assert_eq!(turn.end_time - start, 12000.);
    assert_eq!(turn.duration_ms, Some(11994));
    assert_eq!(turn.first_token_ms, Some(192));
    assert_eq!(
        root.spans
            .iter()
            .filter(|s| s.track == "commentary")
            .count(),
        1
    );
    let reasoning: Vec<_> = root
        .spans
        .iter()
        .chain(&audit.spans)
        .filter(|s| s.track == "inference")
        .map(|s| (s.name.as_str(), s.start_time - start, s.end_time - start))
        .collect();
    assert_eq!(
        reasoning,
        [("Reasoning", 200., 550.), ("Reasoning", 1500., 1500.)]
    );
    assert!(!root.spans.iter().any(|s| s.name.contains("never_replay")));
    let context: Vec<_> = root
        .spans
        .iter()
        .filter(|s| s.track == "context" || s.usage.is_some())
        .map(|s| (s.name.as_str(), s.start_time - start, s.end_time - start))
        .collect();
    assert_eq!(
        context,
        [
            ("Compaction", 8100., 9000.),
            ("Compaction usage", 8950., 8950.),
            ("Context compacted", 9100., 9100.),
            ("Response usage", 11100., 11100.)
        ]
    );
}

#[test]
fn partial_poll_does_not_extend_the_launch_or_fabricate_a_result() {
    let [root, _, audit] = family();
    let start = root.metadata.start_time;
    let calls: Vec<_> = audit
        .spans
        .iter()
        .filter(|s| s.process_id.as_deref() == Some("41"))
        .map(|s| {
            (
                s.status.as_str(),
                s.start_time - start,
                s.end_time - start,
                s.output_line,
            )
        })
        .collect();
    assert_eq!(
        calls,
        [
            ("complete", 2100., 2300., Some(8)),
            ("incomplete", 3500., 3500., None)
        ]
    );
    assert_eq!(audit.turns[0].status, "running");
    assert_eq!(audit.turns[0].end_time - start, 3500.);
}

#[test]
fn only_the_joined_child_contributes_once_even_in_reverse_file_order() {
    let mut sessions = family();
    let root_id = sessions[0].metadata.id.clone();
    let start = sessions[0].metadata.start_time;
    let review = &sessions[1];
    let wrapper = review.spans.iter().find(|s| s.track == "code").unwrap();
    for command in review.spans.iter().filter(|s| s.track == "shell") {
        assert_eq!(command.cell_window.as_ref(), Some(&wrapper.id));
    }
    for _ in 0..2 {
        let graph = analyze(&sessions, &root_id, start, start + 12000.);
        assert_eq!(graph.parallelism.peak, 3);
        assert_eq!(graph.parallelism.overlap_ms, 5900.);
        let joins: Vec<_> = graph
            .flows
            .iter()
            .filter(|f| f.kind == "wait")
            .map(|f| (f.source_time - start, f.target_time - start, f.inferred))
            .collect();
        assert_eq!(joins, [(7000., 8000., true)]);
        let path = graph.path;
        assert_eq!(
            (path.total, path.observed, path.inferred),
            (12000., 7450., 4550.)
        );
        let selected = analyze(&sessions, &root_id, start + 3000., start + 8000.).path;
        let intervals: Vec<_> = selected
            .segments
            .iter()
            .map(|s| {
                (
                    s.start - start,
                    s.end - start,
                    s.span.track.as_str(),
                    s.span.status.as_str(),
                )
            })
            .collect();
        assert_eq!(
            intervals,
            [
                (3000., 3100., "code", "complete"),
                (3100., 4000., "shell", "complete"),
                (4000., 5000., "shell", "error"),
                (5000., 6000., "shell", "complete"),
                (6000., 6500., "code", "complete"),
                (6500., 7000., "gap", "unattributed"),
                (7000., 8000., "agent_wait", "complete")
            ]
        );
        sessions.reverse();
    }
}
