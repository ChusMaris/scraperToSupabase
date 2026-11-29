## ADDED Requirements

### Requirement: Reject regressive full live snapshots atomically
For an existing live match, the API SHALL reject a full snapshot if either incoming team score is lower than its persisted score. Rejection SHALL leave the match row and all associated player statistics, shots, score evolution, and movements unchanged. The API SHALL return HTTP 409 with `code: "stale_live_snapshot"`. Snapshots whose two scores are both equal to or greater than the persisted scores SHALL continue through normal persistence.

#### Scenario: Reject a snapshot with a lower local score
- **WHEN** a full live snapshot has a local score below the stored local score
- **THEN** the API returns HTTP 409 with the stale-snapshot code and leaves the complete persisted snapshot unchanged

#### Scenario: Reject a snapshot with a lower visitor score
- **WHEN** a full live snapshot has a visitor score below the stored visitor score
- **THEN** the API returns HTTP 409 with the stale-snapshot code and leaves the complete persisted snapshot unchanged

#### Scenario: Persist a snapshot with equal or higher scores
- **WHEN** a full live snapshot has both scores equal to or greater than the stored scores
- **THEN** the API persists it using the existing repeated-snapshot behavior

#### Scenario: Preserve legacy imports
- **WHEN** a request uses the legacy federation import endpoint without a live match ID
- **THEN** it continues through the legacy persistence path without the live monotonic-score rule

### Requirement: Reject regressive live score-only updates
The `/api/federation/live-score` endpoint SHALL atomically update a match only when both incoming team scores are equal to or greater than their persisted values. If an existing match would be regressed, the endpoint SHALL return HTTP 409 with `code: "stale_live_score"` and SHALL NOT modify either score. A missing match SHALL continue to return HTTP 404.

#### Scenario: Reject a score-only update that lowers either score
- **WHEN** a live-score update would lower either the local or visitor score
- **THEN** the endpoint returns HTTP 409 with the stale-score code and does not change the stored score

#### Scenario: Accept equal or higher score-only values
- **WHEN** both scores in a live-score update are equal to or greater than the stored values
- **THEN** the endpoint updates the score and returns success

#### Scenario: Distinguish stale score from a missing match
- **WHEN** a live-score update matches no row because the match does not exist
- **THEN** the endpoint returns HTTP 404 rather than the stale-score response
