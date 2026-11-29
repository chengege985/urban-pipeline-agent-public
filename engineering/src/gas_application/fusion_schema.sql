CREATE TABLE build_manifest (
    version INTEGER PRIMARY KEY CHECK(version = 1),
    stable_sha256 TEXT NOT NULL, body TEXT NOT NULL
);
CREATE TABLE source_snapshots (
    snapshot_id TEXT PRIMARY KEY NOT NULL,
    source_id TEXT NOT NULL UNIQUE,
    version TEXT NOT NULL,
    body TEXT NOT NULL,
    UNIQUE(snapshot_id, source_id)
);
CREATE TABLE capability_status (
    capability_id TEXT PRIMARY KEY NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('available','unavailable','draft_only')),
    reason TEXT NOT NULL
);
CREATE TABLE nodes (
    node_id TEXT PRIMARY KEY NOT NULL,
    snapshot_id TEXT NOT NULL REFERENCES source_snapshots(snapshot_id),
    original_index INTEGER NOT NULL,
    body TEXT NOT NULL,
    UNIQUE(snapshot_id, original_index), UNIQUE(node_id, snapshot_id)
);
CREATE TABLE pipes (
    pipe_id TEXT PRIMARY KEY NOT NULL,
    snapshot_id TEXT NOT NULL REFERENCES source_snapshots(snapshot_id),
    original_index INTEGER NOT NULL, execution_pipe_id TEXT NOT NULL UNIQUE,
    from_node_id TEXT NOT NULL, to_node_id TEXT NOT NULL, body TEXT NOT NULL,
    UNIQUE(snapshot_id, original_index), UNIQUE(pipe_id, snapshot_id),
    FOREIGN KEY(from_node_id,snapshot_id) REFERENCES nodes(node_id,snapshot_id),
    FOREIGN KEY(to_node_id,snapshot_id) REFERENCES nodes(node_id,snapshot_id)
);
CREATE INDEX pipes_from ON pipes(from_node_id);
CREATE INDEX pipes_to ON pipes(to_node_id);
CREATE TABLE sources (
    source_id TEXT PRIMARY KEY NOT NULL, snapshot_id TEXT NOT NULL,
    original_index INTEGER NOT NULL, node_id TEXT NOT NULL, body TEXT NOT NULL,
    UNIQUE(snapshot_id, original_index),
    FOREIGN KEY(node_id,snapshot_id) REFERENCES nodes(node_id,snapshot_id)
);
CREATE TABLE building_loads (
    load_id TEXT PRIMARY KEY NOT NULL, snapshot_id TEXT NOT NULL,
    original_index INTEGER NOT NULL, node_id TEXT NOT NULL, body TEXT NOT NULL,
    UNIQUE(snapshot_id, original_index),
    FOREIGN KEY(node_id,snapshot_id) REFERENCES nodes(node_id,snapshot_id)
);
CREATE INDEX building_loads_node ON building_loads(node_id);
CREATE TABLE pipe_cohorts (
    cohort_id TEXT PRIMARY KEY NOT NULL,
    snapshot_id TEXT NOT NULL REFERENCES source_snapshots(snapshot_id),
    parent_cohort_id TEXT, body TEXT NOT NULL,
    UNIQUE(cohort_id, snapshot_id),
    FOREIGN KEY(parent_cohort_id,snapshot_id) REFERENCES pipe_cohorts(cohort_id,snapshot_id)
);
CREATE TABLE pipe_cohort_links (
    link_id TEXT NOT NULL UNIQUE, pipe_id TEXT NOT NULL, cohort_id TEXT NOT NULL,
    snapshot_id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(pipe_id,cohort_id),
    FOREIGN KEY(pipe_id,snapshot_id) REFERENCES pipes(pipe_id,snapshot_id),
    FOREIGN KEY(cohort_id,snapshot_id) REFERENCES pipe_cohorts(cohort_id,snapshot_id)
);
CREATE INDEX pipe_cohort_reverse ON pipe_cohort_links(cohort_id,pipe_id);
CREATE TABLE historical_cohort_stats (
    stat_id TEXT PRIMARY KEY NOT NULL, source_id TEXT NOT NULL,
    snapshot_id TEXT NOT NULL,
    cohort_id TEXT NOT NULL REFERENCES pipe_cohorts(cohort_id),
    event_kind TEXT NOT NULL, reporting_year INTEGER NOT NULL,
    count INTEGER NOT NULL CHECK(typeof(count)='integer' AND count >= 0),
    denominator INTEGER NOT NULL CHECK(typeof(denominator)='integer' AND denominator >= count),
    denominator_scope TEXT NOT NULL, observation_scope TEXT NOT NULL, unit TEXT NOT NULL, body TEXT NOT NULL,
    UNIQUE(stat_id,cohort_id,event_kind,snapshot_id),
    FOREIGN KEY(snapshot_id,source_id) REFERENCES source_snapshots(snapshot_id,source_id),
    UNIQUE(source_id,snapshot_id,reporting_year,cohort_id,event_kind,denominator_scope,observation_scope)
);
CREATE TABLE cohort_stat_links (
    link_id TEXT PRIMARY KEY NOT NULL, cohort_id TEXT NOT NULL REFERENCES pipe_cohorts(cohort_id),
    event_kind TEXT NOT NULL, stat_id TEXT, snapshot_id TEXT NOT NULL REFERENCES source_snapshots(snapshot_id),
    status TEXT NOT NULL, body TEXT NOT NULL, UNIQUE(cohort_id,event_kind),
    CHECK((status = 'available' AND stat_id IS NOT NULL) OR (status = 'unavailable' AND stat_id IS NULL)),
    FOREIGN KEY(stat_id,cohort_id,event_kind,snapshot_id)
        REFERENCES historical_cohort_stats(stat_id,cohort_id,event_kind,snapshot_id)
);
CREATE TABLE accident_cases (
    case_id TEXT PRIMARY KEY NOT NULL, snapshot_id TEXT NOT NULL REFERENCES source_snapshots(snapshot_id),
    body TEXT NOT NULL, UNIQUE(case_id,snapshot_id)
);
CREATE TABLE case_topics (
    topic_id TEXT PRIMARY KEY NOT NULL, case_id TEXT NOT NULL, snapshot_id TEXT NOT NULL,
    evidence_id TEXT NOT NULL, body TEXT NOT NULL,
    UNIQUE(topic_id,case_id,snapshot_id),
    FOREIGN KEY(case_id,snapshot_id) REFERENCES accident_cases(case_id,snapshot_id),
    FOREIGN KEY(evidence_id,topic_id,case_id,snapshot_id)
        REFERENCES case_evidence(evidence_id,topic_id,case_id,snapshot_id) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE case_evidence (
    evidence_id TEXT PRIMARY KEY NOT NULL, topic_id TEXT NOT NULL, case_id TEXT NOT NULL,
    snapshot_id TEXT NOT NULL, body TEXT NOT NULL,
    UNIQUE(evidence_id,topic_id,case_id,snapshot_id),
    FOREIGN KEY(topic_id,case_id,snapshot_id) REFERENCES case_topics(topic_id,case_id,snapshot_id)
);
CREATE INDEX case_evidence_topic ON case_evidence(topic_id);
CREATE TABLE cohort_case_links (
    link_id TEXT PRIMARY KEY NOT NULL, cohort_id TEXT NOT NULL REFERENCES pipe_cohorts(cohort_id),
    case_id TEXT NOT NULL, topic_id TEXT NOT NULL, evidence_id TEXT NOT NULL,
    snapshot_id TEXT NOT NULL, body TEXT NOT NULL, UNIQUE(cohort_id,topic_id),
    FOREIGN KEY(evidence_id,topic_id,case_id,snapshot_id)
        REFERENCES case_evidence(evidence_id,topic_id,case_id,snapshot_id)
);
