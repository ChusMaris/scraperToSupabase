## ADDED Requirements

### Requirement: Keep legacy and live federation imports on separate endpoints
The API SHALL preserve `POST /api/federation/import` as the original federation-import endpoint and SHALL provide `POST /api/federation/live-import` for MatchOnline snapshots. The original endpoint SHALL retain its request and persistence behavior for requests without `liveMatchId` and SHALL reject requests containing `liveMatchId` with an explicit instruction to use the live endpoint. The live endpoint SHALL require a valid numeric `liveMatchId`, validate complete stats and play-by-play payloads, and use that value as the stable source identity for the match.

#### Scenario: First snapshot for a direct match
- **WHEN** `/api/federation/live-import` receives a valid match snapshot with a numeric `liveMatchId`
- **THEN** it persists the match using that ID as the source identity

#### Scenario: Existing client omits the direct-match ID
- **WHEN** an existing federation import client submits a valid request without `liveMatchId` to `/api/federation/import`
- **THEN** the API processes it using the existing request contract and identity fallback

#### Scenario: Direct-match payload is sent to the legacy endpoint
- **WHEN** a request with `liveMatchId` is sent to `/api/federation/import`
- **THEN** the API rejects it and identifies `/api/federation/live-import` as the correct route

#### Scenario: Live endpoint omits the direct-match ID
- **WHEN** `/api/federation/live-import` receives a snapshot without `liveMatchId`
- **THEN** the API rejects it before persistence

#### Scenario: Invalid direct-match ID
- **WHEN** the API receives a non-numeric `liveMatchId`
- **THEN** it rejects the request with a non-success response and an explicit validation error

### Requirement: Replace match data on repeated imports without duplicates
For repeated snapshots with the same `liveMatchId`, the API SHALL update the existing match and replace its score evolution and movements with the latest snapshot. It SHALL upsert numeric player statistics without deleting previously stored player rows that are absent from or omitted by the latest snapshot. Shot details SHALL be replaced only when the latest snapshot includes shot rows. It SHALL NOT create duplicate match or child rows for data repeated across snapshots.

#### Scenario: Reimport an unchanged snapshot
- **WHEN** the API receives the same live match snapshot more than once with the same `liveMatchId`
- **THEN** only one match exists for that ID and its associated data contains no duplicate movements, score evolution, shots, or statistics

#### Scenario: Reimport a snapshot with new movements
- **WHEN** the API receives a later snapshot for an existing `liveMatchId` containing additional movements or updated scores
- **THEN** the same match is retained and its associated data reflects the latest snapshot, including the new movements

#### Scenario: Reimport a snapshot without player statistics
- **WHEN** a later snapshot for an existing `liveMatchId` contains no numeric player-stat rows
- **THEN** the API updates the match, score evolution, and movements without deleting previously stored player-stat rows

#### Scenario: Reject an incomplete snapshot
- **WHEN** a live snapshot lacks fields required by the existing normalizer or persistence layer
- **THEN** the API returns a non-success response describing the missing or invalid data and does not report a successful import

### Requirement: Resolve play-by-play actors without fabricating player data
For live snapshots, the API SHALL link an event to a player using the PBP actor UUID, name, dorsal, and team UUID when those fields are present. It SHALL preserve events without player identity as match movements with no player association, and SHALL retain the original event type ID and code. It SHALL use movement and shot identifiers distinct from the actor UUID, namespace persisted movement and shot UUIDs by stable match identity, and ensure each such UUID appears at most once in a snapshot. It SHALL NOT create placeholder players or zero-valued player statistics when the boxscore contains no named player or numeric statistics; it SHALL derive missing player points from PBP score transitions attributed to the player's team and count each `F1` event with a resolved player actor as one personal foul. Boxscore numeric values SHALL take precedence over derived values, and this derivation SHALL apply only to the live endpoint.

#### Scenario: Resolve a PBP actor missing from the boxscore
- **WHEN** an event contains a player UUID, actor name, dorsal, and team UUID but the boxscore player has only a UUID
- **THEN** the API creates/uses the named player and links the event to that player and team without inventing individual statistics

#### Scenario: Preserve a period event without an actor
- **WHEN** a PBP event such as `INIPER`/121 or `FINPER`/116 has no actor identity
- **THEN** the API persists it as a match movement with no player ID and retains its event type ID and code

#### Scenario: Use boxscore-provided player statistics
- **WHEN** a named PBP actor has numeric player statistics in the latest boxscore
- **THEN** the API links the actor to that boxscore player and persists the available statistics

#### Scenario: Fall back to a period stat when cumulative values are absent
- **WHEN** a player's period-zero boxscore record has no numeric values but another period has numeric statistics
- **THEN** the API persists statistics from the available period instead of dropping that player's row

#### Scenario: Normalize player values from the live streaming schema
- **WHEN** a live boxscore player provides points and personal fouls as `data.score` and `data.personal`
- **THEN** the API normalizes and persists those values as player points and fouls

#### Scenario: Derive missing points and fouls from live play-by-play
- **WHEN** the live boxscore contains only player UUIDs and empty statistics, while PBP contains attributed score transitions and `F1` events
- **THEN** the API persists the actor's points from the score increments and one personal foul per `F1` event, without changing the legacy import behavior

#### Scenario: Derive live player plus-minus
- **WHEN** a live boxscore omits player `onCourtPlusMinus` and PBP contains attributed score transitions and substitutions
- **THEN** the API derives each player's plus-minus from score differentials during their on-court intervals and persists it as `mas_menos`, without changing the legacy import behavior

#### Scenario: Infer the initial live lineup only when unambiguous
- **WHEN** the live boxscore has no declared starters
- **THEN** the API infers the initial lineup only when first-period PBP identifies exactly five starters for each team and includes matching initial movements in the snapshot; otherwise it leaves starter plus-minus uncalculated

#### Scenario: Preserve the previous live plus-minus when a snapshot cannot derive it
- **WHEN** a repeated live snapshot omits or cannot derive a player's plus-minus
- **THEN** the transactional upsert retains that player's previously persisted `mas_menos`

#### Scenario: Event has no movement UUID
- **WHEN** a PBP event has an actor UUID but no movement UUID
- **THEN** the API generates a unique movement identity instead of reusing the actor UUID

#### Scenario: Same provider movement UUID appears in two matches
- **WHEN** two live matches contain the same provider movement UUID
- **THEN** the API persists distinct movement UUIDs scoped to each match

### Requirement: Persist live snapshots atomically without losing omitted player stats
For requests to `/api/federation/live-import`, the API SHALL upsert the match, player statistics, shots, score evolution, and movements within one database transaction. It SHALL upsert numeric player-stat rows without deleting previously stored player rows omitted by a later snapshot, and SHALL replace shot details only when new shot rows are supplied. Score evolution and movements SHALL reflect the latest snapshot. If the transaction fails, the previously persisted match and associated data SHALL remain intact. Requests to `/api/federation/import` SHALL continue through the existing persistence path and SHALL NOT invoke the live snapshot RPC.

#### Scenario: Successful live snapshot update
- **WHEN** a valid repeated snapshot is persisted for an existing `liveMatchId`
- **THEN** one match remains, provided player-stat rows are updated without duplicates, and score evolution and movements reflect the newest snapshot

#### Scenario: Later snapshot omits a previously stored player
- **WHEN** a later snapshot has numeric stats for some players but omits another player with previously stored stats
- **THEN** the omitted player's previous stats remain while supplied player rows are updated

#### Scenario: Live snapshot write fails
- **WHEN** any match-specific row in the transactional replacement fails to write
- **THEN** the transaction rolls back and the previously persisted match snapshot remains available

#### Scenario: Existing import client uses the legacy endpoint
- **WHEN** a request without `liveMatchId` is submitted to `/api/federation/import`
- **THEN** the API does not invoke the new live snapshot RPC and retains existing persistence behavior

### Requirement: Preserve federation playing time in integer seconds
The API SHALL persist federation player playing time as integer seconds in `tiempo_jugado`, matching the database column and source field `computed.seconds`. Stats SHALL convert these values for display and aggregation.

#### Scenario: Persist a live player time
- **WHEN** a federation snapshot reports `computed.seconds` as 596 seconds
- **THEN** the API persists `tiempo_jugado` as integer `596` and Stats displays `9:56`

#### Scenario: Persist a legacy federation import time
- **WHEN** a federation import without `liveMatchId` reports player time in seconds
- **THEN** the API persists the integer seconds unchanged in `tiempo_jugado`

### Requirement: Return safe live player-stat diagnostics
Successful responses from `/api/federation/live-import` SHALL include counts for source boxscore players, normalized players, normalized player-stat records, records with numeric values, and rows sent to the live snapshot RPC. Diagnostics SHALL contain counts only and SHALL NOT expose player names or statistic values.

#### Scenario: Diagnose a live snapshot's player-stat pipeline
- **WHEN** the live endpoint successfully normalizes and persists a snapshot
- **THEN** the response reports the source, normalization, and RPC row counts without player data
