// Generated from the Rust contract types of crates/turboux-core by
// `cargo run -p turboux-core --bin gen-types`. Do not edit: change the Rust type and run the
// command again. The test `generated_types_are_current` fails while this file is stale.

/**
 * Branded identifier. Rule: `^[a-z][a-z0-9._-]{0,79}$, no ".."`.
 */
export type ProjectId = string & { readonly __brand: "ProjectId" };

/**
 * Branded identifier. Rule: `^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$, no ".."`.
 */
export type ScreenId = string & { readonly __brand: "ScreenId" };

/**
 * Branded identifier. Rule: `^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$, no ".."`.
 */
export type StateId = string & { readonly __brand: "StateId" };

/**
 * Branded identifier. Rule: `^[A-Za-z0-9_.:\-\[\]*]{1,200}$`.
 */
export type ElementId = string & { readonly __brand: "ElementId" };

/**
 * Branded identifier. Rule: `^[A-Za-z0-9_.:-]{1,120}$`.
 */
export type ComponentId = string & { readonly __brand: "ComponentId" };

/**
 * Branded identifier. Rule: `^o-[0-9a-f]{8}$ or ^i-[0-9a-z]{6,40}$`.
 */
export type RecordId = string & { readonly __brand: "RecordId" };

/**
 * Branded identifier. Rule: `^[a-z0-9][a-z0-9._-]{0,63}$, no ".."`.
 */
export type ItemName = string & { readonly __brand: "ItemName" };

/**
 * Branded identifier. Rule: `^job-[0-9a-f]{8}$`.
 */
export type JobId = string & { readonly __brand: "JobId" };

/**
 * Integer revision of a project file: 0 to 2^53 - 1. Not branded: clients add and compare revisions.
 */
export type Revision = number;

/**
 * Any JSON value. Used for parts that the model keeps as they are.
 */
export type JsonValue = null | boolean | number | string | Array<JsonValue> | { [key: string]: JsonValue };

/**
 * Format marker of `project.json`.
 */
export type ProjectFormat = "turboux-project";

/**
 * Kind of a project folder. Only the split legacy page exists today.
 */
export type ProjectKind = "legacy-html";

/**
 * How `tux split` cuts the scripts of the page.
 */
export type SplitGranularity = "file" | "declaration";

/**
 * `project.json`: the manifest of a live project.
 *
 * Contract: `format` is `turboux-project`, `version` is 2 (checked by
 * [`crate::validate::project::manifest`]); `id` follows the store ID rule.
 */
export type ProjectManifest = { 
/**
 * Always `turboux-project`.
 */
format: ProjectFormat, 
/**
 * Format version: 2.
 */
version: number, 
/**
 * Project ID.
 */
id: ProjectId, 
/**
 * Title shown in the application.
 */
title: string, 
/**
 * Folder kind.
 */
kind: ProjectKind, 
/**
 * The page that the project was split from.
 */
source: ProjectSource, 
/**
 * Starting viewport of the capture.
 */
viewport?: Size, 
/**
 * The stage element of the page.
 */
stage: Stage, 
/**
 * Shell file name (`shell.html`).
 */
shell: string, 
/**
 * Asset folders copied next to the page (plain folder names).
 */
assetDirs: Array<string>, 
/**
 * Page expressions of the runtime.
 */
runtime: Runtime, 
/**
 * States file name (default `states.json`).
 */
states?: string, 
/**
 * ID map folder name (default `ids`).
 */
ids?: string, 
/**
 * Provenance file name (default `provenance.json`).
 */
provenance?: string, 
/**
 * Rules folder name (default `rules`).
 */
rules?: string, 
/**
 * Build options.
 */
build?: BuildConfig, 
/**
 * Split facts written by `tux split`.
 */
split?: SplitConfig, 
/**
 * Game tree of the read-only adapter (`live-contract.md` 9.4).
 */
game?: GameConfig, };

/**
 * `project.json` `source`.
 */
export type ProjectSource = { 
/**
 * Absolute path of the page that the project follows (read only, `live-contract.md` 9.11).
 */
path?: string, 
/**
 * File name of the page.
 */
file: string, 
/**
 * sha256 of the page (64 lower case hex digits).
 */
sha256?: string, 
/**
 * Date of the last split (ISO 8601).
 */
splitAt?: string, };

/**
 * A width and a height in CSS pixels.
 */
export type Size = { 
/**
 * Width.
 */
width: number, 
/**
 * Height.
 */
height: number, };

/**
 * `project.json` `stage`.
 */
export type Stage = { 
/**
 * CSS selector of the stage element.
 */
selector: string, 
/**
 * Design width of the stage.
 */
designWidth?: number, 
/**
 * Design height of the stage.
 */
designHeight?: number, 
/**
 * Page chrome to hide in embed mode.
 */
chrome?: StageChrome, };

/**
 * `stage.chrome`: selectors and CSS that embed mode applies.
 */
export type StageChrome = { 
/**
 * Owner note.
 */
note?: string, 
/**
 * Selectors to hide.
 */
hide?: Array<string>, 
/**
 * Extra CSS of embed mode.
 */
css?: string, };

/**
 * `project.json` `runtime`: JavaScript expressions evaluated in the page.
 */
export type Runtime = { 
/**
 * Truthy when the page is ready.
 */
ready?: string, 
/**
 * Text that names the current screen state.
 */
stateKey?: string, 
/**
 * Fixed clock of the harness (ISO 8601).
 */
clock?: string, 
/**
 * Seed of the harness random numbers.
 */
seed?: number, };

/**
 * `project.json` `build`.
 */
export type BuildConfig = { 
/**
 * Options of the single-file build.
 */
single?: SingleBuild, };

/**
 * `build.single`.
 */
export type SingleBuild = { 
/**
 * Text patches of the single-file build, applied in order.
 */
patches?: Array<BuildPatch>, };

/**
 * One text patch of a build: replace `find` by `replace`, `count` times (all when absent).
 */
export type BuildPatch = { 
/**
 * Owner note.
 */
note?: string, 
/**
 * Text to find (not empty).
 */
find: string, 
/**
 * Replacement text.
 */
replace: string, 
/**
 * Expected number of hits (integer, 0 or more).
 */
count?: number, };

/**
 * `project.json` `split`: what the last `tux split` wrote.
 */
export type SplitConfig = { 
/**
 * Cut granularity.
 */
granularity?: SplitGranularity, 
/**
 * Group rules file (`split.groups.json`).
 */
groups?: string, 
/**
 * sha256 of the shell at the last split.
 */
shell?: string, 
/**
 * Parts of the last split, with their hashes (the base of the conflict check).
 */
parts?: Array<SplitPart>, 
/**
 * Embedded data file names (`embedded/<sha12>.<ext>`).
 */
embedded?: Array<string>, };

/**
 * One part of a split: a style or module file.
 */
export type SplitPart = { 
/**
 * Project-relative file name.
 */
file: string, 
/**
 * Size in bytes.
 */
bytes?: number, 
/**
 * sha256 of the content.
 */
sha256: string, };

/**
 * `project.json` `game`: the game tree that the read-only adapter indexes.
 */
export type GameConfig = { 
/**
 * Root folder of the game tree (never written by the tool).
 */
root: string, 
/**
 * Content folders, relative to the root.
 */
content: Array<string>, 
/**
 * Source folders, relative to the root.
 */
source: Array<string>, 
/**
 * Asset name prefixes to index.
 */
assetPrefixes: Array<string>, 
/**
 * Folder names to skip.
 */
skipDirs?: Array<string>, 
/**
 * Owner note.
 */
note?: string, };

/**
 * What a split group rule matches.
 */
export type SplitMatchOn = "name" | "banner";

/**
 * `split.groups.json`: rules that group the chunks of a declaration split into files.
 */
export type SplitGroups = { 
/**
 * Format version.
 */
version?: number, 
/**
 * Owner note.
 */
note?: string, 
/**
 * Rules in order; the first match wins.
 */
groups: Array<SplitGroupRule>, };

/**
 * One rule of `split.groups.json`.
 */
export type SplitGroupRule = { 
/**
 * Target group (file stem under `modules/`).
 */
group: string, 
/**
 * What the regular expression tests.
 */
on?: SplitMatchOn, 
/**
 * Regular expression (JavaScript syntax).
 */
match: string, 
/**
 * Regular expression on the script file name that limits the rule.
 */
script?: string, };

/**
 * Format marker of a chunk map.
 */
export type ChunksFormat = "turboux-chunks";

/**
 * `modules/<NN_name>.chunks.json`: where the chunks of one script went.
 */
export type ChunkMap = { 
/**
 * Always `turboux-chunks`.
 */
format: ChunksFormat, 
/**
 * Format version.
 */
version: number, 
/**
 * The script this map belongs to.
 */
script: string, 
/**
 * First chunk number.
 */
first: number, 
/**
 * Last chunk number.
 */
last: number, 
/**
 * Files that hold the chunks.
 */
files: Array<string>, };

/**
 * Navigation pattern of a screen (`PATTERNS` of the reference).
 */
export type Pattern = "tabs" | "filter.rotator" | "tile.grid" | "ribbon" | "list" | "popup" | "unknown" | (string & {});

/**
 * Kind of a flow edge. No kind is a plain forward edge.
 */
export type EdgeKind = "back" | "global" | (string & {});

/**
 * A pattern field: one pattern or a list.
 */
export type PatternField = Pattern | Array<Pattern>;

/**
 * `flow.json`: the screens of the project and the links between them.
 */
export type Flow = { 
/**
 * Format version: 1 (another value is a warning).
 */
version?: number, 
/**
 * Owner note.
 */
note?: string, 
/**
 * The first screen.
 */
start?: ScreenId, 
/**
 * Order of the live bridge and of the ID maps: popups and overlays first.
 */
screenOrder?: Array<ScreenId>, 
/**
 * Lanes of the canvas.
 */
groups?: Array<FlowGroup>, 
/**
 * The screens.
 */
screens: Array<FlowScreen>, 
/**
 * The links.
 */
edges?: Array<FlowEdge>, };

/**
 * One lane of the flow.
 */
export type FlowGroup = { 
/**
 * Group ID.
 */
id: string, 
/**
 * Title.
 */
title?: string, };

/**
 * One screen of the flow.
 */
export type FlowScreen = { 
/**
 * Screen ID.
 */
id: ScreenId, 
/**
 * JavaScript condition: true when the page shows this screen (first true wins).
 */
when?: string, 
/**
 * Title.
 */
title?: string, 
/**
 * Lane.
 */
group?: string, 
/**
 * Navigation pattern(s).
 */
pattern?: PatternField, 
/**
 * The state of the screen picture.
 */
default?: StateId, 
/**
 * States of the screen.
 */
states?: Array<StateId>, 
/**
 * Tab labels.
 */
tabs?: Array<string>, 
/**
 * Owner note.
 */
note?: string, };

/**
 * One link of the flow.
 */
export type FlowEdge = { 
/**
 * Source screen (an unknown screen is a warning, so this is plain text).
 */
from: string, 
/**
 * Target screen (plain text, see `from`).
 */
to: string, 
/**
 * The control that follows the link.
 */
via?: string, 
/**
 * The input that follows the link.
 */
input?: string, 
/**
 * Edge kind; none is a plain edge.
 */
kind?: EdgeKind, 
/**
 * Owner note.
 */
note?: string, };

/**
 * `states.json`: the states of the golden set and of the live view.
 */
export type StatesFile = { 
/**
 * Format version (1).
 */
version?: number, 
/**
 * Revision (absent in hand-written files).
 */
revision?: Revision, 
/**
 * Owner note.
 */
note?: string, 
/**
 * Values for every state.
 */
defaults?: StateDefaults, 
/**
 * The states, in capture order.
 */
states: Array<StateEntry>, };

/**
 * `states.json` `defaults`.
 */
export type StateDefaults = { 
/**
 * Settle time after the setup, in ms.
 */
settleMs?: number, 
/**
 * Per-channel pixel tolerance.
 */
tolerance?: number, 
/**
 * Pixels that may differ.
 */
maxPixels?: number, 
/**
 * Steps run before the setup of each state.
 */
before?: Array<SetupStep>, };

/**
 * One state of `states.json`.
 */
export type StateEntry = { 
/**
 * State ID.
 */
id: StateId, 
/**
 * Screen of the state, when the flow does not list it.
 */
screen?: ScreenId, 
/**
 * Title.
 */
title?: string, 
/**
 * Setup steps (one step or a list).
 */
setup?: StepList, 
/**
 * Tags.
 */
tags?: Array<string>, 
/**
 * Steps run before the setup (replaces `defaults.before`).
 */
before?: Array<SetupStep>, 
/**
 * Settle time in ms.
 */
settleMs?: number, 
/**
 * JavaScript condition that proves the setup reached the state.
 */
expect?: string, 
/**
 * Per-channel pixel tolerance.
 */
tolerance?: number, 
/**
 * Pixels that may differ.
 */
maxPixels?: number, 
/**
 * False: compare the geometry only.
 */
pixel?: boolean, 
/**
 * Selectors whose pixels the compare ignores.
 */
mask?: Array<string>, 
/**
 * Owner note.
 */
note?: string, };

/**
 * The `setup` of a state: one step or a list (the reference accepts both).
 */
export type StepList = Array<SetupStep> | SetupStep;

/**
 * One setup step (`checkStep` of the reference). The variants are tried in this order.
 */
export type SetupStep = string | AdvanceStep | KeyStep | WaitStep | IdleStep;

/**
 * `{ "advance": ms }`.
 */
export type AdvanceStep = { 
/**
 * Milliseconds.
 */
advance: number, };

/**
 * `{ "key": name }`.
 */
export type KeyStep = { 
/**
 * Key name of the browser (`Escape`, `a`).
 */
key: string, };

/**
 * `{ "wait": condition, "timeout"?: ms }`.
 */
export type WaitStep = { 
/**
 * JavaScript condition.
 */
wait: string, 
/**
 * Time limit in ms (default 10000).
 */
timeout?: number, };

/**
 * `{ "idle": true, "timeout"?: ms }`.
 */
export type IdleStep = { 
/**
 * Always true.
 */
idle: true, 
/**
 * Time limit in ms.
 */
timeout?: number, };

/**
 * One `ids/<name>.json` file: one map or a list of maps.
 */
export type IdMapFile = Array<IdMap> | IdMap;

/**
 * Element ID map of one screen (or a shared map: file name starts with `_`).
 */
export type IdMap = { 
/**
 * Screen of the map; default: the file name without `.json`. A shared map names itself
 * (`_shared`), so this is the map name, not always a flow screen ID.
 */
screen?: string, 
/**
 * JavaScript condition: the map applies while it is true (default `true`).
 */
when?: string, 
/**
 * Owner note.
 */
note?: string, 
/**
 * The elements. The first map that claims an element wins.
 */
elements: Array<IdElement>, };

/**
 * One element of an ID map.
 */
export type IdElement = { 
/**
 * Element ID (`[*]` for a repeated item).
 */
id: ElementId, 
/**
 * CSS selector under the stage.
 */
selector: string, 
/**
 * Component name.
 */
component?: ComponentId, };

/**
 * Origin of an asset or an element (SPEC section 9). Only the UI owner sets a value other
 * than `unknown` as a fact.
 */
export type ProvenanceValue = "game" | "authored" | "ai-placeholder" | "ai-accepted" | "unknown";

/**
 * `provenance.json`.
 */
export type ProvenanceFile = { 
/**
 * Format version (1).
 */
version?: number, 
/**
 * Revision (absent before the first service write).
 */
revision?: Revision, 
/**
 * The allowed values (the five values when absent).
 */
values?: Array<ProvenanceValue>, 
/**
 * Owner note.
 */
note?: string, 
/**
 * Rules for asset files, tried in order.
 */
assets: Array<ProvenanceRecord>, 
/**
 * Rules for page elements, tried in order.
 */
elements: Array<ProvenanceRecord>, };

/**
 * One provenance rule. An asset rule has `match`; an element rule has `selector`.
 */
export type ProvenanceRecord = { 
/**
 * Asset path or glob (asset rules).
 */
match?: string, 
/**
 * CSS selector (element rules).
 */
selector?: string, 
/**
 * The value. Absent on a rule that a reviewer has not set yet.
 */
provenance?: ProvenanceValue, 
/**
 * Why an agent thinks so.
 */
hint?: string, 
/**
 * What the item stands for in the game.
 */
standsFor?: string | null, 
/**
 * Note of the reviewer.
 */
note?: string, 
/**
 * Name of the reviewer.
 */
reviewer?: string, 
/**
 * Date of the review (ISO 8601).
 */
reviewedAt?: string, };

/**
 * Status of an override record (`live-contract.md` 9.3). Only `pending` and `requested` change
 * the page.
 */
export type RecordStatus = "pending" | "requested" | "rejected" | "proposed" | "applied";

/**
 * Operation of an override record. Absent means `set`.
 */
export type RecordOp = "set" | "insert";

/**
 * CSS properties that an override record can set (`PROPS` of the reference). None of them
 * can load a resource or run code. The order is the order of the generated style rule.
 */
export type CssProperty = "translate" | "width" | "height" | "color" | "background-color" | "font-size" | "font-weight" | "opacity" | "border-radius" | "visibility" | "display" | "position" | "left" | "top";

/**
 * Groups of the token registry (`live-contract.md` 9.1).
 */
export type TokenGroupName = "color" | "fontSize" | "radius" | "fontFamily";

/**
 * `overrides.json`.
 */
export type OverridesFile = { 
/**
 * Format marker, when a tool wrote one (the service keeps it).
 */
format?: string, 
/**
 * Format version (1).
 */
version: number, 
/**
 * Revision.
 */
revision: Revision, 
/**
 * The records (old files: `overrides`).
 */
records: Array<OverrideRecord>, };

/**
 * The target of a record: an element ID (with the instance index of a repeated item) or a CSS
 * path. An insert record names the parent.
 */
export type OverrideTarget = { 
/**
 * Element ID.
 */
id?: ElementId, 
/**
 * Instance number of a repeated item, from 1.
 */
index?: number, 
/**
 * Stable CSS path under the stage.
 */
path?: string, };

/**
 * Text of a record: a plain text for a set record, `{ <prop>: text }` for an insert record.
 */
export type OverrideText = string | { [key: string]: string };

/**
 * One override record: a design change request made in Edit mode (`live-contract.md` 6.3, 9.2).
 *
 * The field order is the order of `validateRecord`, so a written record has the bytes of the
 * reference. Build one from client input with [`crate::validate::overrides::normalize_record`].
 */
export type OverrideRecord = { 
/**
 * `insert` for an insert record; absent for a set record.
 */
op?: RecordOp, 
/**
 * Component of an insert record.
 */
component?: ComponentId, 
/**
 * Child index of an insert record under its parent (0 to 10000).
 */
index?: number, 
/**
 * The element (or the parent of an insert).
 */
target: OverrideTarget, 
/**
 * Screen of the record.
 */
screen: ScreenId | null, 
/**
 * State scope; `null` for every state.
 */
state: StateId | null, 
/**
 * State key of the scope (needed with `state`).
 */
stateKey: string | null, 
/**
 * CSS changes.
 */
css: { [key: string]: string }, 
/**
 * Text change.
 */
text?: OverrideText, 
/**
 * Token name of each style value that matches a token.
 */
tokens?: { [key: string]: string }, 
/**
 * True when a style value of a token group matches no token.
 */
offToken?: boolean, 
/**
 * Note of the author.
 */
note: string, 
/**
 * Author name.
 */
author: string, 
/**
 * Date of the record (ISO 8601).
 */
date: string, 
/**
 * Status.
 */
status: RecordStatus, 
/**
 * Why the record was rejected, or the note of a hand-off.
 */
reason?: string, 
/**
 * The tool that made a proposed record (`{ concept: "<id>" }`): up to 8 short scalars.
 */
source?: { [key: string]: JsonValue }, 
/**
 * Record ID.
 */
id: RecordId, };

/**
 * Format marker of a feedback file.
 */
export type FeedbackFormat = "turboux-feedback";

/**
 * How the element ID of a comment was found.
 */
export type IdSource = "map" | "auto";

/**
 * Status of a comment.
 */
export type CommentStatus = "open" | "done";

/**
 * A feedback file: `feedback/comments.json` (written by the service) or an imported reviewer
 * file (`feedback/<date>-<name>.json`, never changed by the service).
 */
export type FeedbackFile = { 
/**
 * Always `turboux-feedback`.
 */
format: FeedbackFormat, 
/**
 * Format version (1).
 */
version: number, 
/**
 * Revision (service file only).
 */
revision?: Revision, 
/**
 * Project ID.
 */
project: ProjectId, 
/**
 * Author of the file.
 */
author?: string, 
/**
 * Date of the export (ISO 8601).
 */
exportedAt?: string, 
/**
 * The comments.
 */
comments: Array<Comment>, };

/**
 * One comment on an element.
 */
export type Comment = { 
/**
 * Element ID (map ID or an automatic ID of the overlay: free text up to 200 characters).
 */
elementId: string, 
/**
 * How the ID was found.
 */
idSource: IdSource, 
/**
 * State key at the time of the comment.
 */
stateKey: string, 
/**
 * Text.
 */
text: string, 
/**
 * Rectangle of the element `[x, y, w, h]` in design pixels.
 */
rect?: [number, number, number, number], 
/**
 * CSS selector of the element.
 */
selector?: string, 
/**
 * Screen named by the overlay.
 */
screen?: ScreenId, 
/**
 * State named by the overlay.
 */
state?: StateId, 
/**
 * Number in the file, from 1, unique per file.
 */
n: number, 
/**
 * Status.
 */
status: CommentStatus, 
/**
 * Creation date (ISO 8601).
 */
createdAt?: string, 
/**
 * Author name.
 */
author?: string, 
/**
 * Unique ID (`c-<uuid>` for comments of the service).
 */
uid?: string, 
/**
 * Date of the last status change.
 */
updatedAt?: string, 
/**
 * Author of the last status change.
 */
updatedBy?: string, };

/**
 * Evidence level of a screen (proposal section 6): E0 (mockup only) to E5.
 */
export type Evidence = "E0" | "E1" | "E2" | "E3" | "E4" | "E5";

/**
 * State of a tracker issue.
 */
export type IssueState = "reported" | "open" | "fixed" | "closed";

/**
 * `tracker/status.json`: the authored part of the tracker.
 */
export type TrackerFile = { 
/**
 * Format version (1).
 */
version?: number, 
/**
 * Revision.
 */
revision?: Revision, 
/**
 * Owner note.
 */
note?: string, 
/**
 * Status per screen.
 */
screens: { [key: string]: ScreenStatus }, };

/**
 * Tracker status of one screen. `null` clears a field.
 */
export type ScreenStatus = { 
/**
 * Evidence level.
 */
evidence?: Evidence | null, 
/**
 * Game status (free text up to 40 characters: `in-progress`, `none-known`).
 */
game?: string | null, 
/**
 * Owner of the screen.
 */
owner?: string | null, 
/**
 * Native asset or class names.
 */
native?: Array<string>, 
/**
 * Notes.
 */
notes?: string, 
/**
 * Issues.
 */
issues?: Array<TrackerIssue>, };

/**
 * One issue of a screen.
 */
export type TrackerIssue = { 
/**
 * Issue ID.
 */
id: string, 
/**
 * Class of the issue.
 */
class?: string | null, 
/**
 * Text.
 */
text: string, 
/**
 * Where the issue was found.
 */
source?: string | null, 
/**
 * State.
 */
state?: IssueState, };

/**
 * `tokens/tokens.json`: the token registry, derived from the project by `tux tokens extract`.
 */
export type TokensFile = { 
/**
 * Format version (1).
 */
version?: number, 
/**
 * Revision.
 */
revision?: Revision, 
/**
 * Date of the extract.
 */
date?: string, 
/**
 * Owner note.
 */
note?: string, 
/**
 * Golden folder of the extract.
 */
golden?: string, 
/**
 * Tokens per group (`color`, `fontSize`, `radius`, `fontFamily`).
 */
groups: { [key: string]: Array<Token> }, 
/**
 * Pairs of almost equal values (merge candidates).
 */
near: Array<NearPair>, };

/**
 * One token. A name is stable: a value keeps its name on the next extract.
 */
export type Token = { 
/**
 * Token name (`color.gray.5`, `size.24`).
 */
name: string, 
/**
 * CSS value.
 */
value: string, 
/**
 * Count of uses in the sources.
 */
uses?: number, 
/**
 * Files that use the value.
 */
files?: Array<string>, 
/**
 * Count of states whose geometry shows the value.
 */
states?: number, };

/**
 * Two token names with almost equal values.
 */
export type NearPair = { 
/**
 * Token group.
 */
group: string, 
/**
 * First token name.
 */
a: string, 
/**
 * Second token name.
 */
b: string, 
/**
 * Distance of the values (group unit).
 */
distance: number, };

/**
 * Status of a component of the registry.
 */
export type ComponentStatus = "mapped" | "candidate";

/**
 * Kind of a component prop.
 */
export type PropKind = "text" | "image";

/**
 * `components/components.json`: the component registry.
 */
export type ComponentsFile = { 
/**
 * Format version (1).
 */
version?: number, 
/**
 * Revision.
 */
revision?: Revision, 
/**
 * Date of the extract.
 */
date?: string, 
/**
 * Golden folder of the extract.
 */
golden?: string, 
/**
 * Owner note.
 */
note?: string, 
/**
 * The components. An ID can appear twice in files of older tools; the first one wins.
 */
components: Array<Component>, };

/**
 * One component of the registry.
 */
export type Component = { 
/**
 * Component ID.
 */
id: ComponentId, 
/**
 * Title.
 */
title?: string, 
/**
 * Pattern name.
 */
pattern?: string | null, 
/**
 * Selectors of the instances.
 */
selectors: Array<string>, 
/**
 * Instance count per screen.
 */
instances: { [key: string]: number }, 
/**
 * Template file (`templates/<id>.html`), or `null`.
 */
template?: string | null, 
/**
 * Props of the template.
 */
props: Array<ComponentProp>, 
/**
 * How to rebuild the component.
 */
recipe?: Recipe, 
/**
 * Status.
 */
status: ComponentStatus, };

/**
 * One prop of a component template.
 */
export type ComponentProp = { 
/**
 * Prop name (`^[A-Za-z0-9_.-]{1,40}$`).
 */
name: string, 
/**
 * Kind.
 */
kind: PropKind, 
/**
 * Selector of the node inside the template.
 */
selector?: string, };

/**
 * The recipe of a component: the detail written by `tux components extract`, or a free text
 * of an older file.
 */
export type Recipe = RecipeDetail | string;

/**
 * Recipe detail.
 */
export type RecipeDetail = { 
/**
 * Tag and classes of the root (`div.card.big`).
 */
root?: string | null, 
/**
 * `[width, height]` of the representative instance.
 */
size?: [number, number] | null, 
/**
 * Style files that define a rule of the classes.
 */
css?: Array<string>, 
/**
 * Element IDs of the instances (20 at most).
 */
ids?: Array<string>, 
/**
 * State of the representative instance.
 */
state?: string | null, };

/**
 * `components/vocabulary.json`: names of the component vocabulary (a tool file).
 */
export type VocabularyFile = { 
/**
 * Format version.
 */
version?: number, 
/**
 * Revision.
 */
revision?: Revision, 
/**
 * Note.
 */
note?: string, 
/**
 * Entries, kept as they are.
 */
components: Array<JsonValue>, };

/**
 * Format marker of a bindings file.
 */
export type BindingsFormat = "turboux-bindings";

/**
 * Integration verdict of an element binding.
 */
export type Verdict = "REUSE" | "EXTEND" | "NEW";

/**
 * `bindings/unreal.json`: links from screens, elements and assets to the game.
 */
export type BindingsFile = { 
/**
 * Always `turboux-bindings`.
 */
format?: BindingsFormat, 
/**
 * Format version (1).
 */
version?: number, 
/**
 * Revision.
 */
revision?: Revision, 
/**
 * Adapter name (`unreal`).
 */
adapter?: string, 
/**
 * Owner note.
 */
note?: string, 
/**
 * Screen bindings.
 */
screens: { [key: string]: ScreenBinding }, 
/**
 * Element bindings.
 */
elements: { [key: string]: ElementBinding }, 
/**
 * Asset bindings, by provenance key.
 */
assets: { [key: string]: AssetBinding }, };

/**
 * A screen binding: a widget name, or the full entry.
 */
export type ScreenBinding = string | ScreenBindingEntry;

/**
 * Full screen binding.
 */
export type ScreenBindingEntry = { 
/**
 * Widget Blueprint name (300 characters).
 */
widget?: string | null, 
/**
 * C++ class (200 characters).
 */
class?: string | null, 
/**
 * Definition asset (300 characters).
 */
definition?: string | null, 
/**
 * Note (2000 characters).
 */
note?: string | null, };

/**
 * Element binding.
 */
export type ElementBinding = { 
/**
 * Widget name inside the Widget Blueprint (200 characters).
 */
widget?: string | null, 
/**
 * C++ class (200 characters).
 */
class?: string | null, 
/**
 * Asset name (300 characters).
 */
asset?: string | null, 
/**
 * Integration verdict.
 */
verdict?: Verdict | null, 
/**
 * Note (2000 characters).
 */
note?: string | null, };

/**
 * Asset binding.
 */
export type AssetBinding = { 
/**
 * Asset name (300 characters).
 */
asset?: string | null, 
/**
 * Note (2000 characters).
 */
note?: string | null, };

/**
 * Format marker of the Unreal index.
 */
export type UnrealIndexFormat = "turboux-unreal-index";

/**
 * Kind of a reflected C++ type.
 */
export type ClassKind = "UCLASS" | "USTRUCT" | "UENUM" | "UINTERFACE";

/**
 * `.turboux/unreal-index.json`: asset file names and reflected C++ types of the game tree.
 * The tool never opens a `.uasset` file. The file can hold tens of thousands of entries:
 * read it with [`crate::json::parse_typed`].
 */
export type UnrealIndex = { 
/**
 * Always `turboux-unreal-index`.
 */
format: UnrealIndexFormat, 
/**
 * Format version (1).
 */
version: number, 
/**
 * Date of the index.
 */
date: string, 
/**
 * Game root.
 */
root: string, 
/**
 * Content folders.
 */
content: Array<string>, 
/**
 * Source folders.
 */
source: Array<string>, 
/**
 * Asset prefixes.
 */
assetPrefixes: Array<string>, 
/**
 * Counts and time of the scan.
 */
stats?: { [key: string]: number }, 
/**
 * Assets.
 */
assets: Array<UnrealAsset>, 
/**
 * Reflected types.
 */
classes: Array<UnrealClass>, 
/**
 * Header files seen.
 */
headers: Array<string>, };

/**
 * One asset file of the index.
 */
export type UnrealAsset = { 
/**
 * File name without extension.
 */
name: string, 
/**
 * Path relative to the root.
 */
path: string, 
/**
 * Modified time (ISO 8601).
 */
modified: string, 
/**
 * Size in bytes.
 */
size: number, };

/**
 * One reflected C++ type of the index.
 */
export type UnrealClass = { 
/**
 * Type name.
 */
name: string, 
/**
 * Macro kind.
 */
kind: ClassKind, 
/**
 * Header path relative to the root.
 */
file: string, 
/**
 * Line of the macro.
 */
line: number, };

/**
 * Origin of an input intent.
 */
export type IntentSource = "measured" | "authored";

/**
 * `screens/<screen>/screen.json`: the authored part of a contract (`live-contract.md` 9.5).
 */
export type ScreenSpec = { 
/**
 * Format version (1).
 */
version: number, 
/**
 * Screen ID (the service writes it; older files have none).
 */
screen?: ScreenId, 
/**
 * Revision.
 */
revision?: Revision, 
/**
 * Data fields of the screen.
 */
data: Array<SpecDataField>, 
/**
 * Input intents.
 */
intents: Array<Intent>, 
/**
 * Focus rules.
 */
focus: Focus, 
/**
 * Other screens or systems that the screen needs.
 */
dependencies: Array<string>, 
/**
 * Reviewer name.
 */
reviewer?: string | null, };

/**
 * One data field of a screen spec. `null` and `""` both mean "not given".
 */
export type SpecDataField = { 
/**
 * Field name (120 characters, no control character).
 */
field: string, 
/**
 * Type (60 characters).
 */
type?: string | null, 
/**
 * Owner system (80 characters).
 */
owner?: string | null, 
/**
 * How the screen reads it (300 characters).
 */
read?: string | null, 
/**
 * Event that changes it (300 characters).
 */
event?: string | null, 
/**
 * Note (2000 characters).
 */
note?: string | null, };

/**
 * One input intent of a screen.
 */
export type Intent = { 
/**
 * Intent ID (`safeName`: `^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$`).
 */
id: string, 
/**
 * Label (120 characters).
 */
label?: string | null, 
/**
 * Gamepad glyph names joined with `+` (40 characters).
 */
pad?: string | null, 
/**
 * Keyboard glyph names joined with `+` (40 characters).
 */
key?: string | null, 
/**
 * States in which the intent is offered.
 */
states: Array<StateId>, 
/**
 * Origin (default `authored`).
 */
source: IntentSource, };

/**
 * Focus rules of a screen.
 */
export type Focus = { 
/**
 * Element that has the focus when the screen opens.
 */
onOpen: string | null, 
/**
 * Element that has the focus after a back from a child screen.
 */
afterBack: string | null, 
/**
 * Note.
 */
note: string, };

/**
 * Decision of the owner on a lint finding (`live-contract.md` 9.6).
 */
export type DecisionKind = "exception" | "fix" | "wontfix";

/**
 * `rules/decisions.json`. A key is a finding key, or a group key `<rule>|<screen>`.
 */
export type DecisionsFile = { 
/**
 * Format version (1).
 */
version?: number, 
/**
 * Revision.
 */
revision?: Revision, 
/**
 * Owner note.
 */
note?: string, 
/**
 * Decisions by key.
 */
decisions: { [key: string]: Decision }, };

/**
 * One decision.
 */
export type Decision = { 
/**
 * The decision.
 */
decision: DecisionKind, 
/**
 * Owner of the decision.
 */
owner?: string | null, 
/**
 * Reason.
 */
reason?: string, 
/**
 * Date (ISO 8601).
 */
date?: string | null, };

/**
 * Severity of a lint finding.
 */
export type Severity = "error" | "warning" | "info";

/**
 * Ratchet status of a finding.
 */
export type FindingStatus = "new" | "accepted" | "exception";

/**
 * Format marker of a findings file.
 */
export type LintFormat = "turboux-lint";

/**
 * `.turboux/lint/findings.json`: the output of `tux lint`.
 */
export type LintFindingsFile = { 
/**
 * Always `turboux-lint`.
 */
format: LintFormat, 
/**
 * Format version (1).
 */
version: number, 
/**
 * Date of the run.
 */
date: string, 
/**
 * Project ID.
 */
project: string, 
/**
 * Golden folder of the run.
 */
golden?: string | null, 
/**
 * One summary per rule.
 */
summary: Array<RuleSummary>, 
/**
 * Ratchet result.
 */
ratchet?: RatchetResult, 
/**
 * The findings.
 */
findings: Array<Finding>, };

/**
 * Summary of one lint rule.
 */
export type RuleSummary = { 
/**
 * Rule ID.
 */
id: string, 
/**
 * One line description.
 */
describe?: string, 
/**
 * False when the project gives no data for the rule.
 */
configured?: boolean, 
/**
 * Notes of the rule.
 */
notes?: Array<string>, 
/**
 * Rule statistics (free shape).
 */
stats?: { [key: string]: JsonValue }, 
/**
 * Counts per severity.
 */
counts?: { [key: string]: number }, };

/**
 * Ratchet result of a lint run.
 */
export type RatchetResult = { 
/**
 * Count of new findings.
 */
new?: number, 
/**
 * Baseline keys not found any more.
 */
fixed?: Array<string>, };

/**
 * One lint finding. `key` is stable between runs.
 */
export type Finding = { 
/**
 * Rule ID.
 */
rule: string, 
/**
 * Severity.
 */
severity: Severity, 
/**
 * State of the finding.
 */
state?: string, 
/**
 * Screen of the finding.
 */
screen?: string, 
/**
 * Element ID or path.
 */
element?: string, 
/**
 * Source file.
 */
file?: string, 
/**
 * Line in the file.
 */
line?: number, 
/**
 * Count of a counted finding (the ratchet compares it).
 */
count?: number, 
/**
 * Stable key.
 */
key: string, 
/**
 * Message.
 */
message: string, 
/**
 * Ratchet status.
 */
status?: FindingStatus, 
/**
 * Baseline count when the count grew.
 */
grewFrom?: number, 
/**
 * Decision of the owner that applies.
 */
decision?: FindingDecision, };

/**
 * The decision attached to a finding by the lint run.
 */
export type FindingDecision = { 
/**
 * Key of the decision (finding key or group key).
 */
key: string, 
/**
 * Decision.
 */
decision: DecisionKind, 
/**
 * Owner.
 */
owner: string | null, 
/**
 * Reason.
 */
reason: string, 
/**
 * Date.
 */
date: string | null, };

/**
 * Format marker of the lint baseline.
 */
export type BaselineFormat = "turboux-lint-baseline";

/**
 * `rules/lint-baseline.json`: keys of the accepted findings, with an optional count.
 */
export type LintBaseline = { 
/**
 * Always `turboux-lint-baseline`.
 */
format: BaselineFormat, 
/**
 * Format version (1).
 */
version: number, 
/**
 * Date of the update.
 */
date?: string, 
/**
 * Project ID.
 */
project?: string, 
/**
 * Accepted keys; the value is the accepted count or `null`.
 */
keys: { [key: string]: number | null }, };

/**
 * A lint rule configuration file (`rules/<rule>.json`): free shape, read by the lint rules.
 */
export type RuleConfig = { [key: string]: JsonValue };

/**
 * Status of a concept.
 */
export type ConceptStatus = "open" | "applied" | "dropped";

/**
 * Provenance of a concept: always authored.
 */
export type ConceptProvenance = "authored";

/**
 * `concepts/<screen>/<conceptId>/concept.json`: an artist or Figma concept over a screen.
 */
export type Concept = { 
/**
 * Format version (1).
 */
version: number, 
/**
 * Revision.
 */
revision: Revision, 
/**
 * Concept ID (the folder name).
 */
id: ItemName, 
/**
 * Screen (the parent folder name).
 */
screen: ScreenId, 
/**
 * State of the picture, or `null`.
 */
state: StateId | null, 
/**
 * Title (200 characters).
 */
title: string, 
/**
 * Author.
 */
author: string, 
/**
 * Creation date.
 */
date: string, 
/**
 * Picture file (`image.png` or `image.jpg`), or `null`.
 */
image: string | null, 
/**
 * Layer file (`layers.json`), or `null`.
 */
layers: string | null, 
/**
 * Always `authored`.
 */
provenance: ConceptProvenance, 
/**
 * Status.
 */
status: ConceptStatus, };

/**
 * `intake/<name>/intake.json`: metadata of an uploaded, untrusted page.
 */
export type IntakeMeta = { 
/**
 * Format version (1).
 */
version: number, 
/**
 * Revision.
 */
revision: Revision, 
/**
 * Page name (the folder name).
 */
name: ItemName, 
/**
 * Uploader.
 */
author?: string, 
/**
 * Upload date.
 */
date?: string, 
/**
 * Size in bytes.
 */
bytes?: number, 
/**
 * sha256 of the page.
 */
sha256?: string, };

/**
 * Computed style subset of the harness (`STYLE` of `harness.js`), in its order.
 * All values are the CSS text of `getComputedStyle`; a long `backgroundImage` is a hash.
 */
export type StyleSubset = { 
/**
 * `color`.
 */
color?: string, 
/**
 * `background-color`.
 */
backgroundColor?: string, 
/**
 * `background-image` (`none`, or `hash:<8 hex>:<length>`).
 */
backgroundImage?: string, 
/**
 * `font-family`.
 */
fontFamily?: string, 
/**
 * `font-size`.
 */
fontSize?: string, 
/**
 * `font-weight`.
 */
fontWeight?: string, 
/**
 * `opacity`.
 */
opacity?: string, 
/**
 * `border-radius`.
 */
borderRadius?: string, 
/**
 * `visibility`.
 */
visibility?: string, };

/**
 * `golden/<state>.geom.json`: the geometry of one state, every element under the stage in
 * document order. Read it with [`crate::json::parse_typed`]: no tree, linear time.
 */
export type Geometry = { 
/**
 * State ID.
 */
id: StateId, 
/**
 * State key at capture time, or `null`.
 */
stateKey: string | null, 
/**
 * False: geometry only, no pixel compare.
 */
pixel: boolean, 
/**
 * Per-channel pixel tolerance.
 */
tolerance: number, 
/**
 * Pixels that may differ.
 */
maxPixels: number, 
/**
 * Mask selectors of the state.
 */
mask: Array<string>, 
/**
 * Rectangles of the mask selectors.
 */
masks: Array<MaskRect>, 
/**
 * The stage.
 */
stage: GeomStage, 
/**
 * Design size `[width, height]`.
 */
design: [number, number], 
/**
 * Elements in document order.
 */
elements: Array<GeomElement>, 
/**
 * Screens whose ID map was active (the capture had ID maps).
 */
idScreens?: Array<string>, };

/**
 * One rectangle of a mask selector.
 */
export type MaskRect = { 
/**
 * The selector.
 */
selector: string, 
/**
 * The rectangle.
 */
rect: [number, number, number, number], };

/**
 * The stage of a geometry.
 */
export type GeomStage = { 
/**
 * Stage selector.
 */
selector: string, 
/**
 * Stage rectangle in the viewport.
 */
rect: [number, number, number, number], 
/**
 * Stage scale (4 decimals).
 */
scale: number, };

/**
 * One element of a geometry (`__tux.measure` of `harness.js`).
 */
export type GeomElement = { 
/**
 * Stable CSS path from the stage: `tag:nth-child(i)` joined with `>`.
 */
path: string, 
/**
 * Tag name, lower case.
 */
tag: string, 
/**
 * Class attribute, trimmed.
 */
cls: string, 
/**
 * Rectangle, or `null` when the element has no box.
 */
rect: [number, number, number, number] | null, 
/**
 * Own text, white space collapsed, 80 characters at most.
 */
text: string, 
/**
 * Style subset.
 */
style: StyleSubset, 
/**
 * Image source (`img`, `video`, `image`, `source`): a path or a hash.
 */
src?: string, 
/**
 * Canvas only: the canvas is not blank.
 */
ink?: boolean, 
/**
 * Element ID from the ID maps.
 */
id?: ElementId, 
/**
 * Index among the matches of a repeated ID.
 */
idn?: number, };

/**
 * Capture status of a state.
 */
export type CaptureStatus = "ok" | "error";

/**
 * `golden/index.json`: the index of a golden set.
 */
export type GoldenIndex = { 
/**
 * Tool version (`tux-golden/1`).
 */
tool?: string, 
/**
 * Capture date.
 */
date?: string, 
/**
 * The captured page.
 */
source?: GoldenSource, 
/**
 * Project ID and title.
 */
project?: GoldenProject | null, 
/**
 * Browser of the capture.
 */
browser?: GoldenBrowser, 
/**
 * Runner configuration.
 */
config?: { [key: string]: JsonValue }, 
/**
 * Total time in ms.
 */
totalMs?: number, 
/**
 * Counts.
 */
summary?: GoldenSummary, 
/**
 * One record per state.
 */
states: Array<GoldenState>, };

/**
 * The page of a capture.
 */
export type GoldenSource = { 
/**
 * File path or URL.
 */
label?: string, 
/**
 * URL of the capture.
 */
url?: string, 
/**
 * sha256 of the page, or `null`.
 */
sha256?: string | null, };

/**
 * Project of a capture.
 */
export type GoldenProject = { 
/**
 * Project ID.
 */
id: string, 
/**
 * Title.
 */
title?: string, };

/**
 * Browser of a capture.
 */
export type GoldenBrowser = { 
/**
 * Product string.
 */
product?: string, 
/**
 * Command line flags.
 */
flags?: Array<string>, };

/**
 * Counts of a capture.
 */
export type GoldenSummary = { 
/**
 * States captured.
 */
states: number, 
/**
 * States with status ok.
 */
ok: number, 
/**
 * States with an error.
 */
errors: number, 
/**
 * Page errors over all states.
 */
pageErrors: number, };

/**
 * One state record of `golden/index.json`, in the key order of `golden-capture.mjs`.
 */
export type GoldenState = { 
/**
 * State ID.
 */
id: StateId, 
/**
 * Title.
 */
title?: string, 
/**
 * Status.
 */
status: CaptureStatus, 
/**
 * State key, or `null`.
 */
stateKey?: string | null, 
/**
 * Page errors: script exceptions, console errors and browser log errors.
 */
errors: Array<PageErrorEntry>, 
/**
 * Time of the state in ms.
 */
ms?: number, 
/**
 * Time per phase in ms.
 */
phases?: { [key: string]: number }, 
/**
 * Setup error.
 */
setupError?: string, 
/**
 * Screenshots taken until two were equal.
 */
shots?: number, 
/**
 * True when the pictures never settled.
 */
unstable?: boolean, 
/**
 * Stage scale.
 */
scale?: number, 
/**
 * Stage position when it moved.
 */
stageMoved?: [number, number], 
/**
 * Count of elements with an ID.
 */
ids?: number, 
/**
 * Element IDs whose selector failed.
 */
badIdSelectors?: Array<string>, 
/**
 * Count of elements.
 */
elements?: number, 
/**
 * Capture error.
 */
captureError?: string, };

/**
 * One page error of a capture (`page.errors` of `cdp.mjs`), in the key order of the reference.
 */
export type PageError = { 
/**
 * `exception`, `console`, `log` or `load`.
 */
type: string, 
/**
 * Log source (`network`, `javascript`), for a `log` error.
 */
source?: string, 
/**
 * Message text (one to three lines joined, 500 characters at most for a console error).
 */
text: string, 
/**
 * URL of the script or of the resource.
 */
url?: string, 
/**
 * Line number of an exception.
 */
line?: number, };

/**
 * One entry of the page errors of a state: the record that the capture writes, or a plain
 * text (older or hand-made index files).
 */
export type PageErrorEntry = PageError | string;

/**
 * Format marker of a contract.
 */
export type ContractFormat = "turboux-contract";

/**
 * `screens/<screen>/rev-<N>/contract.json`: a frozen screen contract (version 1 or 2).
 * A revision is never changed after its creation.
 */
export type Contract = { 
/**
 * Always `turboux-contract`.
 */
format: ContractFormat, 
/**
 * 1, or 2 with `spec`, `bindings` and `tokens`.
 */
version: number, 
/**
 * Screen ID.
 */
screen: ScreenId, 
/**
 * Revision of the contract (from 1).
 */
revision: number, 
/**
 * Freeze date.
 */
date: string, 
/**
 * Source page and golden set.
 */
source?: ContractSource, 
/**
 * Tool version.
 */
tool?: string, 
/**
 * States of the screen.
 */
states: Array<ContractState>, 
/**
 * Elements by ID.
 */
elements: Array<ContractElement>, 
/**
 * IDs of the maps that no state shows.
 */
absent?: Array<ElementId>, 
/**
 * Assets that the states show.
 */
assets: Array<ContractAsset>, 
/**
 * Count of visible elements with no ID, per state.
 */
unmapped: { [key: string]: number }, 
/**
 * Lint counts per rule.
 */
lint: { [key: string]: number }, 
/**
 * Freeze note.
 */
note?: string, 
/**
 * Screen spec (version 2).
 */
spec?: ContractSpec, 
/**
 * Bindings (version 2), or `null` with no bindings file.
 */
bindings?: ContractBindings | null, 
/**
 * Tokens (version 2), or `null` with no token registry.
 */
tokens?: ContractTokens | null, };

/**
 * Source of a contract.
 */
export type ContractSource = { 
/**
 * sha256 of the page, or `null`.
 */
sha256: string | null, 
/**
 * Date of the golden set, or `null`.
 */
golden: string | null, };

/**
 * One state of a contract.
 */
export type ContractState = { 
/**
 * State ID.
 */
id: StateId, 
/**
 * Title.
 */
title: string, 
/**
 * State key, or `null`.
 */
stateKey: string | null, };

/**
 * One element of a contract.
 */
export type ContractElement = { 
/**
 * Element ID.
 */
id: ElementId, 
/**
 * Component, or `null`.
 */
component: string | null, 
/**
 * Selector of the map entry.
 */
selector: string, 
/**
 * Map (screen or shared map name).
 */
map?: string, 
/**
 * Most instances in one state.
 */
repeat: number, 
/**
 * Instances per state.
 */
states: { [key: string]: Array<ContractInstance> }, };

/**
 * One instance of an element in one state.
 */
export type ContractInstance = { 
/**
 * Rectangle, or `null`.
 */
rect: [number, number, number, number] | null, 
/**
 * Own text.
 */
text: string, 
/**
 * Style subset.
 */
style: StyleSubset, 
/**
 * Visible in the state.
 */
visible: boolean, };

/**
 * One asset of a contract.
 */
export type ContractAsset = { 
/**
 * Asset path.
 */
path: string, 
/**
 * Provenance value, or `none` with no rule.
 */
provenance: string, 
/**
 * What the asset stands for, or `null`.
 */
standsFor: string | null, };

/**
 * The spec section of a contract (version 2).
 */
export type ContractSpec = { 
/**
 * Revision of `screen.json` at the freeze.
 */
revision: number | null, 
/**
 * Data fields.
 */
data: Array<SpecDataField>, 
/**
 * Intents.
 */
intents: Array<Intent>, 
/**
 * Focus rules, or `null`.
 */
focus: Focus | null, 
/**
 * Dependencies.
 */
dependencies: Array<string>, 
/**
 * Reviewer, or `null`.
 */
reviewer: string | null, };

/**
 * The bindings section of a contract (version 2).
 */
export type ContractBindings = { 
/**
 * Screen binding with its resolution status, or `null`.
 */
screen: ResolvedScreenBinding | null, 
/**
 * Element bindings of the contract elements, with their status.
 */
elements: { [key: string]: ResolvedElementBinding }, 
/**
 * Bound elements and element IDs.
 */
coverage: BindingCoverage, };

/**
 * A screen binding and its resolution status (`found`, `missing`, `ambiguous`, `no-index`).
 */
export type ResolvedScreenBinding = { 
/**
 * The binding.
 */
binding: ScreenBinding, 
/**
 * Status, or `null`.
 */
status: string | null, };

/**
 * An element binding and its resolution status (`inner` for a widget inside a Blueprint).
 */
export type ResolvedElementBinding = { 
/**
 * The binding.
 */
binding: ElementBinding, 
/**
 * Status, or `null`.
 */
status: string | null, };

/**
 * Binding coverage of a contract.
 */
export type BindingCoverage = { 
/**
 * Bound elements.
 */
bound: number, 
/**
 * Element IDs.
 */
ids: number, };

/**
 * The tokens section of a contract (version 2).
 */
export type ContractTokens = { 
/**
 * Revision of the registry, or `null`.
 */
registryRevision: number | null, 
/**
 * Style values that match a token.
 */
onToken: number, 
/**
 * Style values that match no token.
 */
offToken: number, 
/**
 * Per element, per style property: the value and its token (`null`: off token).
 */
elements: { [key: string]: { [key: string]: TokenUse } }, };

/**
 * A style value and its token.
 */
export type TokenUse = { 
/**
 * The CSS value.
 */
value: string, 
/**
 * The token name, or `null`.
 */
token: string | null, };

/**
 * `screens/<screen>/latest.json`: the last revision of a contract.
 */
export type ContractLatest = { 
/**
 * Screen ID.
 */
screen: ScreenId, 
/**
 * Last revision.
 */
revision: number, 
/**
 * Freeze date.
 */
date: string, 
/**
 * Folder of the revision (`rev-<N>`).
 */
path: string, };

/**
 * One entry of the contract list (`GET /api/live/<id>/contracts`).
 */
export type ContractListEntry = { 
/**
 * Screen ID.
 */
screen: ScreenId, 
/**
 * Revisions on disk, ascending.
 */
revisions: Array<number>, 
/**
 * The last revision, or `null`.
 */
latest: ContractLatestRef | null, };

/**
 * Revision and date of the last contract.
 */
export type ContractLatestRef = { 
/**
 * Revision.
 */
revision: number, 
/**
 * Date, or `null`.
 */
date: string | null, };

/**
 * `GET /api/live/<id>/contracts`.
 */
export type ContractList = { 
/**
 * One entry per screen with a contract.
 */
contracts: Array<ContractListEntry>, };

/**
 * A contract pack (`pack.md`): metadata for a client; the text is markdown.
 */
export type PackPage = { 
/**
 * A page of lines of the pack.
 */
text: string, 
/**
 * Line count of the pack.
 */
totalLines: number, 
/**
 * Offset of the next page, or `null`.
 */
nextOffset: number | null, };

/**
 * One line of `journal.jsonl`: `{ date, actor, op, summary }`, compact, ASCII.
 */
export type JournalEntry = { 
/**
 * Date of the write (ISO 8601, milliseconds, `Z`).
 */
date: string, 
/**
 * Who wrote (author name, `human`, `MCP client`, `tux freeze`).
 */
actor: string, 
/**
 * Operation (`feedback.add`, `overrides.update`, `job.start`).
 */
op: string, 
/**
 * One line summary.
 */
summary: string, };

/**
 * Optional routes of a server (`CAPABILITIES` of the reference). A client reads the list
 * instead of guessing from a 404. Only the Rust service gives `events` and `exports`.
 */
export type Capability = "pulse" | "presence" | "spec" | "components" | "concepts" | "scene" | "bindings" | "tokens" | "decisions" | "intake" | "unreal-index" | "sync-conflicts" | "source" | "events" | "exports";

/**
 * One entry of `GET /api/live/projects`.
 */
export type ProjectListEntry = { 
/**
 * Project ID.
 */
id: ProjectId, 
/**
 * Title.
 */
title: string, 
/**
 * Count of flow screens.
 */
screens: number, 
/**
 * Count of states.
 */
states: number, 
/**
 * Count of element IDs of the maps.
 */
ids: number, 
/**
 * Open comments.
 */
comments: number, 
/**
 * Sum of the revisions of the service files.
 */
revision: number, 
/**
 * Optional routes of the server.
 */
capabilities: Array<Capability>, };

/**
 * An open count and a total.
 */
export type OpenTotal = { 
/**
 * Open items.
 */
open: number, 
/**
 * All items.
 */
total: number, };

/**
 * Lint counts of a screen or of the project.
 */
export type LintCounts = { 
/**
 * Errors.
 */
error: number, 
/**
 * Warnings.
 */
warning: number, 
/**
 * Information.
 */
info: number, 
/**
 * True when the findings are newer than the golden set.
 */
fresh?: boolean, };

/**
 * An `{ id, title }` pair.
 */
export type IdTitle = { 
/**
 * ID.
 */
id: string, 
/**
 * Title.
 */
title: string, };

/**
 * `GET /api/live/<id>/summary`: project facts, counts, last jobs and one row per screen.
 *
 * Parts that come from the tracker builder of the tooling (`counts.evidence`, `counts.game`,
 * `screens[].golden`, the design facts) are kept as JSON values: their owner is the tooling
 * port (agent RC3), which types them.
 */
export type Summary = { 
/**
 * Project ID.
 */
id: ProjectId, 
/**
 * Title.
 */
title: string, 
/**
 * Start screen, or `null`.
 */
start: string | null, 
/**
 * Flow groups.
 */
groups: Array<JsonValue>, 
/**
 * The followed page, or `null`.
 */
source: SourceView | null, 
/**
 * Optional routes of the server.
 */
capabilities: Array<Capability>, 
/**
 * Sum of the revisions of the service files.
 */
revision: number, 
/**
 * Revision per service file.
 */
revisions: SummaryRevisions, 
/**
 * Counts.
 */
counts: { [key: string]: JsonValue }, 
/**
 * The golden set, or `null`.
 */
golden: SummaryGolden | null, 
/**
 * The last lint run, or `null`.
 */
lint: SummaryLint | null, 
/**
 * Jobs.
 */
jobs: JobsOverview, 
/**
 * Content to review (from the last tracker job), or `null`.
 */
review: Array<ReviewRow> | null, 
/**
 * Warnings of the flow and of the tracker (50 at most).
 */
warnings: Array<string>, 
/**
 * One row per screen.
 */
screens: Array<SummaryScreen>, };

/**
 * `project.json` `source` as the Sync panel shows it.
 */
export type SourceView = { 
/**
 * Followed page path.
 */
path: string | null, 
/**
 * Page file name.
 */
file: string | null, 
/**
 * Page hash.
 */
sha256: string | null, 
/**
 * Date of the last split.
 */
splitAt: string | null, };

/**
 * Revisions of the service files in the summary.
 */
export type SummaryRevisions = { 
/**
 * `feedback/comments.json`.
 */
feedback: number, 
/**
 * `provenance.json`.
 */
provenance: number, 
/**
 * `tracker/status.json`.
 */
tracker: number, 
/**
 * `overrides.json`.
 */
overrides: number, };

/**
 * The golden set in the summary.
 */
export type SummaryGolden = { 
/**
 * Capture date, or `null`.
 */
date: string | null, 
/**
 * Count of states.
 */
states: number, 
/**
 * States with status ok.
 */
ok: number, };

/**
 * The last lint run in the summary.
 */
export type SummaryLint = { 
/**
 * Run date, or `null`.
 */
date: string | null, 
/**
 * Count of findings.
 */
findings: number, };

/**
 * One row of content to review.
 */
export type ReviewRow = { 
/**
 * `asset:<match>` or `element:<selector>`.
 */
key: string, 
/**
 * `asset` or `element`.
 */
kind: string, 
/**
 * Asset match or selector.
 */
match: string, 
/**
 * Provenance value.
 */
provenance: ProvenanceValue | null, 
/**
 * Screens that use the item.
 */
screens: Array<string>, };

/**
 * One screen row of the summary.
 */
export type SummaryScreen = { 
/**
 * Screen ID.
 */
id: ScreenId, 
/**
 * Title.
 */
title: string | null, 
/**
 * Lane.
 */
group: string | null, 
/**
 * Pattern(s).
 */
pattern: JsonValue | null, 
/**
 * States with their titles.
 */
states: Array<IdTitle>, 
/**
 * State of the picture, or `null`.
 */
defaultState: StateId | null, 
/**
 * Evidence level, or `null`.
 */
evidence: Evidence | null, 
/**
 * Game status, or `null`.
 */
game: string | null, 
/**
 * Owner, or `null`.
 */
owner: string | null, 
/**
 * Comments on the screen.
 */
comments: OpenTotal, 
/**
 * Lint counts, or `null`.
 */
lint: LintCounts | null, 
/**
 * Last contract, or `null`.
 */
contract: ContractLatestRef | null, 
/**
 * Pending override records of the screen.
 */
overrides: number, 
/**
 * Issues of the screen.
 */
issues: OpenTotal, 
/**
 * Golden facts of the screen (tooling shape).
 */
golden: JsonValue | null, };

/**
 * One user on a project (`POST /presence`, 30 s time to live).
 */
export type Presence = { 
/**
 * User name.
 */
name: string, 
/**
 * Screen, or `null`.
 */
screen: ScreenId | null, 
/**
 * State, or `null`.
 */
state: StateId | null, 
/**
 * Last report (ISO 8601).
 */
seen: string, };

/**
 * `POST /api/live/<id>/presence` body.
 */
export type PresenceBody = { 
/**
 * User name (80 characters).
 */
name: string, 
/**
 * Screen.
 */
screen: ScreenId | null, 
/**
 * State.
 */
state: StateId | null, 
/**
 * Ignored (the router reads it for every body).
 */
author?: string, };

/**
 * `POST /presence` reply.
 */
export type PresenceReply = { 
/**
 * Users on the project, by name.
 */
presence: Array<Presence>, };

/**
 * Revision per pulse kind (`PULSE_KINDS` of the reference).
 */
export type PulseRevisions = { 
/**
 * Comments.
 */
feedback: number, 
/**
 * Provenance.
 */
provenance: number, 
/**
 * Tracker status.
 */
tracker: number, 
/**
 * Override records.
 */
overrides: number, 
/**
 * Token registry.
 */
tokens: number, 
/**
 * Component registry.
 */
components: number, 
/**
 * Game bindings.
 */
bindings: number, 
/**
 * Lint decisions.
 */
decisions: number, 
/**
 * Screen specs (sum).
 */
spec: number, 
/**
 * Concepts (sum).
 */
concepts: number, 
/**
 * Intake pages (sum).
 */
intake: number, };

/**
 * `GET /api/live/<id>/pulse`: one cheap call that replaces the separate polls.
 */
export type Pulse = { 
/**
 * Sum of `revisions`.
 */
revision: number, 
/**
 * Revision per kind.
 */
revisions: PulseRevisions, 
/**
 * Users on the project.
 */
presence: Array<Presence>, 
/**
 * The running job, or `null`.
 */
job: PulseJob | null, 
/**
 * The newest job in memory, or `null`.
 */
lastJob: PulseLastJob | null, };

/**
 * The running job in the pulse.
 */
export type PulseJob = { 
/**
 * Job ID.
 */
jobId: JobId, 
/**
 * Job type.
 */
type: JobType, 
/**
 * Status.
 */
status: JobStatus, 
/**
 * Start date.
 */
started: string, 
/**
 * Log lines so far.
 */
lines: number, };

/**
 * The newest job in the pulse.
 */
export type PulseLastJob = { 
/**
 * Job ID.
 */
jobId: JobId, 
/**
 * Job type.
 */
type: JobType, 
/**
 * Status.
 */
status: JobStatus, 
/**
 * End date, or `null`.
 */
finished: string | null, };

/**
 * Job types (`JOB_TYPES` of the reference).
 */
export type JobType = "lint" | "golden" | "freeze" | "export" | "flow" | "tracker" | "tokens" | "components" | "unreal-index" | "sync" | "publish-page" | "kit" | "intake-check" | "concept-diff" | "overrides-verify" | "provenance-fill";

/**
 * Status of a job.
 */
export type JobStatus = "running" | "done" | "failed";

/**
 * `POST /api/live/<id>/jobs` body. `args` is checked per type by
 * [`crate::validate::jobs::job_args`].
 */
export type JobStartBody = { 
/**
 * Job type.
 */
type: JobType, 
/**
 * Arguments of the type (an object; default empty).
 */
args: { [key: string]: JsonValue }, };

/**
 * Checked arguments of a job, one variant per type.
 */
export type JobArgs = { "type": "lint" } | { "type": "golden", 
/**
 * State filter.
 */
only?: string, } | { "type": "freeze", 
/**
 * Screen of the flow.
 */
screen: ScreenId, 
/**
 * One line note (300 characters).
 */
note?: string, } | { "type": "export", 
/**
 * Light build (no videos).
 */
lite: boolean, } | { "type": "flow" } | { "type": "tracker" } | { "type": "tokens" } | { "type": "components" } | { "type": "unreal-index" } | { "type": "sync" } | { "type": "publish-page" } | { "type": "kit" } | { "type": "intake-check", 
/**
 * Intake page name.
 */
name: ItemName, } | { "type": "concept-diff", 
/**
 * Screen.
 */
screen: ScreenId, 
/**
 * Concept ID.
 */
concept: ItemName, 
/**
 * Write proposed override records.
 */
propose: boolean, } | { "type": "overrides-verify", 
/**
 * 1 to 50 record IDs.
 */
records: Array<RecordId>, 
/**
 * Remove the records when the verify passes.
 */
close: boolean, } | { "type": "provenance-fill" };

/**
 * Reply of a job start.
 */
export type JobStartReply = { 
/**
 * Job ID.
 */
jobId: JobId, 
/**
 * Status (`running`).
 */
status: JobStatus, };

/**
 * A job as `GET /jobs/<jobId>` gives it.
 */
export type JobView = { 
/**
 * Job ID.
 */
jobId: JobId, 
/**
 * Project ID.
 */
project: ProjectId, 
/**
 * Job type.
 */
type: JobType, 
/**
 * Arguments as given.
 */
args: { [key: string]: JsonValue }, 
/**
 * Status.
 */
status: JobStatus, 
/**
 * Start date.
 */
started: string, 
/**
 * End date, or `null`.
 */
finished: string | null, 
/**
 * Log line count.
 */
lines: number, 
/**
 * Last log lines (200 at most).
 */
log: Array<string>, 
/**
 * Result, or `null` while running.
 */
result: JobResult | null, };

/**
 * The last job of one type (`.turboux/jobs.json`, `jobs.last`).
 */
export type LastJob = { 
/**
 * Job ID.
 */
jobId: JobId, 
/**
 * Status.
 */
status: JobStatus, 
/**
 * Start date.
 */
started: string, 
/**
 * End date, or `null`.
 */
finished: string | null, 
/**
 * Result, or `null`.
 */
result: JobResult | null, };

/**
 * `GET /jobs`: the running job and the last job per type.
 */
export type JobsOverview = { 
/**
 * The running job, or `null`.
 */
running: JsonValue | null, 
/**
 * The last job per type.
 */
last: { [key: string]: LastJob }, };

/**
 * Counts of a lint job result.
 */
export type FindingCounts = { 
/**
 * All findings.
 */
total: number, 
/**
 * Errors (exceptions count as info).
 */
error: number, 
/**
 * Warnings.
 */
warning: number, 
/**
 * Information.
 */
info: number, 
/**
 * Findings with the decision "exception".
 */
exceptions?: number, 
/**
 * New findings, or `null`.
 */
new: number | null, };

/**
 * Size and date of the Unreal index after an index job.
 */
export type IndexFacts = { 
/**
 * Size in bytes.
 */
bytes: number, 
/**
 * Modified time.
 */
modified: string, };

/**
 * Result of a job. Which fields are set depends on the type (`result()` of the reference).
 */
export type JobResult = { 
/**
 * Exit code of the last step.
 */
exitCode: number | null, 
/**
 * Report URL.
 */
report?: string, 
/**
 * Lint counts.
 */
findings?: FindingCounts, 
/**
 * Export URL.
 */
share?: string, 
/**
 * Size of the written file.
 */
bytes?: number, 
/**
 * Frozen screen.
 */
screen?: string, 
/**
 * Frozen revision, or `null`.
 */
revision?: number | null, 
/**
 * Golden counts.
 */
summary?: GoldenSummary, 
/**
 * API route to read again.
 */
api?: string, 
/**
 * Unreal index facts.
 */
index?: IndexFacts, 
/**
 * Kit URL.
 */
kit?: string, 
/**
 * Published page URL.
 */
page?: string, 
/**
 * sha256 of the published page.
 */
sha256?: string, 
/**
 * Intake report URLs.
 */
reports?: Array<string>, 
/**
 * Concept `<screen>/<id>`.
 */
concept?: string, 
/**
 * Concept diff URL.
 */
diff?: string, 
/**
 * Verified record IDs.
 */
records?: Array<string>, 
/**
 * Verify verdict.
 */
ok?: boolean, 
/**
 * Affected states of a verify.
 */
affected?: number, };

/**
 * Reply of a revision-checked write.
 */
export type WriteReply = { 
/**
 * New revision of the file.
 */
revision: Revision, 
/**
 * Journal summary of the write.
 */
summary: string, 
/**
 * ID of the new comment (feedback add).
 */
commentId?: string, 
/**
 * IDs of the upserted records, in order (overrides).
 */
ids?: Array<RecordId>, 
/**
 * Concept ID (concepts).
 */
id?: ItemName, 
/**
 * Screen (concepts).
 */
screen?: ScreenId, };

/**
 * An error reply: `{ error, code }`.
 */
export type ErrorReply = { 
/**
 * Message for a person.
 */
error: string, 
/**
 * Stable machine code ([`crate::CoreError::code`]).
 */
code?: string, };

/**
 * Action of a feedback request.
 */
export type FeedbackAction = "add" | "resolve" | "reopen" | "delete";

/**
 * `POST /api/live/<id>/feedback` body.
 */
export type FeedbackBody = { 
/**
 * Action.
 */
action: FeedbackAction, 
/**
 * Author (80 characters).
 */
author: string, 
/**
 * New comment (`add`).
 */
comment?: NewComment, 
/**
 * Comment ID (other actions).
 */
commentId?: string, 
/**
 * Expected revision (optional for feedback).
 */
expectedRevision?: Revision, };

/**
 * A new comment of a feedback `add`.
 */
export type NewComment = { 
/**
 * Element ID (200 characters).
 */
elementId: string, 
/**
 * `map` or `auto` (default `auto`).
 */
idSource?: IdSource, 
/**
 * State key (200 characters).
 */
stateKey?: string, 
/**
 * Text (2000 characters).
 */
text: string, 
/**
 * Rectangle `[x, y, w, h]`, each value at most 100000 in size.
 */
rect?: [number, number, number, number], 
/**
 * Selector (500 characters).
 */
selector?: string, 
/**
 * Screen.
 */
screen?: ScreenId, 
/**
 * State.
 */
state?: StateId, };

/**
 * A provenance target: an asset match or an element selector (300 characters). Exactly one
 * key: `{ match, selector }` is refused, as the reference refuses it.
 */
export type ProvenanceTarget = { 
/**
 * Asset path or glob.
 */
match: string, } | { 
/**
 * CSS selector.
 */
selector: string, };

/**
 * `POST /api/live/<id>/provenance` body: one `target` or a bulk `targets` list (500).
 */
export type ProvenanceBody = { 
/**
 * Expected revision.
 */
expectedRevision: Revision, 
/**
 * One target.
 */
target?: ProvenanceTarget, 
/**
 * Several targets (one revision, one journal line).
 */
targets?: Array<ProvenanceTarget>, 
/**
 * The value.
 */
provenance: ProvenanceValue, 
/**
 * Note (2000 characters).
 */
note?: string, 
/**
 * Reviewer (80 characters).
 */
reviewer: string, };

/**
 * `POST /api/live/<id>/tracker` body.
 */
export type TrackerBody = { 
/**
 * Expected revision.
 */
expectedRevision: Revision, 
/**
 * Screen of the flow.
 */
screen: ScreenId, 
/**
 * Fields to set.
 */
patch: TrackerPatch, };

/**
 * The patch of a tracker write. `null` clears `evidence`, `game` or `owner`.
 */
export type TrackerPatch = { 
/**
 * Evidence level.
 */
evidence?: Evidence | null, 
/**
 * Game status (40 characters).
 */
game?: string | null, 
/**
 * Owner (80 characters).
 */
owner?: string | null, 
/**
 * Notes (2000 characters); `null` gives the empty text.
 */
notes?: string | null, 
/**
 * Native names (50 names of 120 characters).
 */
native?: Array<string>, 
/**
 * Issues (100).
 */
issues?: Array<TrackerIssue>, };

/**
 * A status change of an override record.
 */
export type StatusChange = { 
/**
 * Record ID.
 */
id: RecordId, 
/**
 * New status.
 */
status: RecordStatus, 
/**
 * Reason or hand-off note (2000 characters).
 */
note?: string, };

/**
 * `POST /api/live/<id>/overrides` body. Each list holds 200 entries at most; one of them is
 * not empty. `upsert` entries are client input: [`crate::validate::overrides::normalize_record`]
 * checks and normalizes each one.
 */
export type OverridesBody = { 
/**
 * Expected revision.
 */
expectedRevision: Revision, 
/**
 * Records to add or replace (raw input).
 */
upsert?: Array<OverrideRecord>, 
/**
 * Record IDs to remove.
 */
remove?: Array<string>, 
/**
 * Status changes.
 */
status?: Array<StatusChange>, };

/**
 * `POST /api/live/<id>/tokens` body: rename a token.
 */
export type TokenRenameBody = { 
/**
 * Expected revision.
 */
expectedRevision: Revision, 
/**
 * Current name (80 characters).
 */
from: string, 
/**
 * New name (`^[a-z][a-z0-9._-]{0,79}$`).
 */
to: string, 
/**
 * Author.
 */
author?: string, };

/**
 * `POST /api/live/<id>/bindings` body: entries to set; `null` removes an entry.
 */
export type BindingsBody = { 
/**
 * Expected revision.
 */
expectedRevision: Revision, 
/**
 * Screen entries (500).
 */
screens?: { [key: string]: ScreenBindingEntry | null }, 
/**
 * Element entries (500).
 */
elements?: { [key: string]: ElementBinding | null }, 
/**
 * Asset entries (500).
 */
assets?: { [key: string]: AssetBinding | null }, 
/**
 * Author.
 */
author?: string, };

/**
 * A decision of a decisions body.
 */
export type DecisionInput = { 
/**
 * The decision.
 */
decision: DecisionKind, 
/**
 * Owner (80 characters; default: the author).
 */
owner?: string, 
/**
 * Reason (2000 characters).
 */
reason?: string, };

/**
 * `POST /api/live/<id>/decisions` body: 1 to 500 keys in `set` and `remove` together.
 */
export type DecisionsBody = { 
/**
 * Expected revision.
 */
expectedRevision: Revision, 
/**
 * Decisions to set; `null` removes.
 */
set?: { [key: string]: DecisionInput | null }, 
/**
 * Keys to remove.
 */
remove?: Array<string>, 
/**
 * Author.
 */
author?: string, };

/**
 * The spec of a spec write.
 */
export type SpecInput = { 
/**
 * Data fields (200).
 */
data?: Array<SpecDataField>, 
/**
 * Intents (200).
 */
intents?: Array<Intent>, 
/**
 * Focus rules.
 */
focus?: Focus, 
/**
 * Dependencies (100).
 */
dependencies?: Array<string>, 
/**
 * Reviewer (80 characters).
 */
reviewer?: string, };

/**
 * `POST /api/live/<id>/spec/<screen>` body.
 */
export type SpecBody = { 
/**
 * Expected revision.
 */
expectedRevision: Revision, 
/**
 * The spec.
 */
spec: SpecInput, 
/**
 * Screen (the route sets it).
 */
screen?: ScreenId, 
/**
 * Author.
 */
author?: string, };

/**
 * Format marker of a scene document (`src/interchange.js`).
 */
export type SceneFormat = "turboui-scene";

/**
 * A layer file of a concept: a scene document of the Figma adapter. The service checks the
 * node tree (5000 nodes, depth 40) and keeps the rest as it is.
 */
export type SceneLayers = { 
/**
 * Always `turboui-scene`.
 */
format: SceneFormat, 
/**
 * The node tree.
 */
nodes: Array<JsonValue>, };

/**
 * `POST /api/live/<id>/concepts` body (2 MiB). No `id`: a new concept.
 */
export type ConceptBody = { 
/**
 * Expected revision (a new concept: 0 or absent).
 */
expectedRevision?: Revision, 
/**
 * Screen of the flow.
 */
screen: ScreenId, 
/**
 * Concept ID of an existing concept.
 */
id?: ItemName, 
/**
 * State of the screen.
 */
state?: StateId | null, 
/**
 * Title (200 characters; required for a new concept).
 */
title?: string, 
/**
 * Author.
 */
author?: string, 
/**
 * Status.
 */
status?: ConceptStatus, 
/**
 * Layers; `null` removes them.
 */
layers?: SceneLayers | null, };

/**
 * A comment as the feedback view gives it: the merged comments of every feedback file.
 */
export type CommentView = { 
/**
 * Comment ID: `uid`, else a hash of author, date and text.
 */
id: string, 
/**
 * True when the comment is in the service file (it can be deleted).
 */
editable: boolean, 
/**
 * Element ID (map ID or an automatic ID of the overlay: free text up to 200 characters).
 */
elementId: string, 
/**
 * How the ID was found.
 */
idSource: IdSource, 
/**
 * State key at the time of the comment.
 */
stateKey: string, 
/**
 * Text.
 */
text: string, 
/**
 * Rectangle of the element `[x, y, w, h]` in design pixels.
 */
rect?: [number, number, number, number], 
/**
 * CSS selector of the element.
 */
selector?: string, 
/**
 * Screen named by the overlay.
 */
screen?: ScreenId, 
/**
 * State named by the overlay.
 */
state?: StateId, 
/**
 * Number in the file, from 1, unique per file.
 */
n: number, 
/**
 * Status.
 */
status: CommentStatus, 
/**
 * Creation date (ISO 8601).
 */
createdAt?: string, 
/**
 * Author name.
 */
author?: string, 
/**
 * Unique ID (`c-<uuid>` for comments of the service).
 */
uid?: string, 
/**
 * Date of the last status change.
 */
updatedAt?: string, 
/**
 * Author of the last status change.
 */
updatedBy?: string, };

/**
 * `GET /api/live/<id>/feedback`.
 */
export type FeedbackView = { 
/**
 * `turboux-feedback`.
 */
format: FeedbackFormat, 
/**
 * 1.
 */
version: number, 
/**
 * Project ID.
 */
project: ProjectId, 
/**
 * Revision of the service file.
 */
revision: Revision, 
/**
 * Merged comments.
 */
comments: Array<CommentView>, 
/**
 * Feedback files that are not valid.
 */
skippedFiles: Array<string>, };

/**
 * `GET /api/live/<id>/overrides`.
 */
export type OverridesView = { 
/**
 * Format version.
 */
version: number, 
/**
 * Revision.
 */
revision: Revision, 
/**
 * The records.
 */
records: Array<OverrideRecord>, };

/**
 * `GET /api/live/<id>/tokens`.
 */
export type TokensView = { 
/**
 * Revision.
 */
revision: Revision, 
/**
 * True when the registry file exists.
 */
exists: boolean, 
/**
 * Tokens per group.
 */
groups: { [key: string]: Array<Token> }, 
/**
 * Merge candidates.
 */
near: Array<NearPair>, };

/**
 * A component with the URL of its template.
 */
export type ComponentView = { 
/**
 * `/live/<id>/template/<componentId>.html`, or `null`.
 */
templateUrl: string | null, 
/**
 * Component ID.
 */
id: ComponentId, 
/**
 * Title.
 */
title?: string, 
/**
 * Pattern name.
 */
pattern?: string | null, 
/**
 * Selectors of the instances.
 */
selectors: Array<string>, 
/**
 * Instance count per screen.
 */
instances: { [key: string]: number }, 
/**
 * Template file (`templates/<id>.html`), or `null`.
 */
template?: string | null, 
/**
 * Props of the template.
 */
props: Array<ComponentProp>, 
/**
 * How to rebuild the component.
 */
recipe?: Recipe, 
/**
 * Status.
 */
status: ComponentStatus, };

/**
 * `GET /api/live/<id>/components`.
 */
export type ComponentsView = { 
/**
 * Revision.
 */
revision: Revision, 
/**
 * True when the registry file exists.
 */
exists: boolean, 
/**
 * The components.
 */
components: Array<ComponentView>, };

/**
 * `GET /api/live/<id>/decisions`.
 */
export type DecisionsView = { 
/**
 * Revision.
 */
revision: Revision, 
/**
 * Decisions by key.
 */
decisions: { [key: string]: Decision }, };

/**
 * A concept as the concepts view gives it.
 */
export type ConceptView = { 
/**
 * Picture URL, or `null`.
 */
imageUrl: string | null, 
/**
 * Layer file URL, or `null`.
 */
layersUrl: string | null, 
/**
 * Format version (1).
 */
version: number, 
/**
 * Revision.
 */
revision: Revision, 
/**
 * Concept ID (the folder name).
 */
id: ItemName, 
/**
 * Screen (the parent folder name).
 */
screen: ScreenId, 
/**
 * State of the picture, or `null`.
 */
state: StateId | null, 
/**
 * Title (200 characters).
 */
title: string, 
/**
 * Author.
 */
author: string, 
/**
 * Creation date.
 */
date: string, 
/**
 * Picture file (`image.png` or `image.jpg`), or `null`.
 */
image: string | null, 
/**
 * Layer file (`layers.json`), or `null`.
 */
layers: string | null, 
/**
 * Always `authored`.
 */
provenance: ConceptProvenance, 
/**
 * Status.
 */
status: ConceptStatus, };

/**
 * `GET /api/live/<id>/concepts[/<screen>]`.
 */
export type ConceptsView = { 
/**
 * Sum of the concept revisions.
 */
revision: number, 
/**
 * Concepts, by screen and date.
 */
concepts: Array<ConceptView>, };

/**
 * One intake page in the intake list.
 */
export type IntakeEntry = { 
/**
 * Page name.
 */
name: ItemName, 
/**
 * Revision of `intake.json`.
 */
revision: Revision, 
/**
 * Uploader, or `null`.
 */
author: string | null, 
/**
 * Upload date, or `null`.
 */
date: string | null, 
/**
 * Size in bytes.
 */
bytes: number, 
/**
 * sha256, or `null`.
 */
sha256: string | null, 
/**
 * Sandboxed URL of the page.
 */
url: string, 
/**
 * Report URLs.
 */
reports: Array<string>, 
/**
 * True when a check report exists.
 */
checked: boolean, };

/**
 * `GET /api/live/<id>/intake`.
 */
export type IntakeList = { 
/**
 * Sum of the revisions.
 */
revision: number, 
/**
 * The pages.
 */
intake: Array<IntakeEntry>, };

/**
 * `GET /api/live/<id>/provenance` rows of the MCP inspect: a record with its kind.
 */
export type ProvenanceRow = { 
/**
 * `asset` or `element`.
 */
kind: string, 
/**
 * Asset path or glob (asset rules).
 */
match?: string, 
/**
 * CSS selector (element rules).
 */
selector?: string, 
/**
 * The value. Absent on a rule that a reviewer has not set yet.
 */
provenance?: ProvenanceValue, 
/**
 * Why an agent thinks so.
 */
hint?: string, 
/**
 * What the item stands for in the game.
 */
standsFor?: string | null, 
/**
 * Note of the reviewer.
 */
note?: string, 
/**
 * Name of the reviewer.
 */
reviewer?: string, 
/**
 * Date of the review (ISO 8601).
 */
reviewedAt?: string, };

/**
 * One page of a bounded list (MCP tools): `{ items, total_count, has_more, next_offset }`.
 */
export type Page<T> = { 
/**
 * The items of the page.
 */
items: Array<T>, 
/**
 * Count of all items.
 */
total_count: number, 
/**
 * True when more items follow.
 */
has_more: boolean, 
/**
 * Offset of the next page, or `null`.
 */
next_offset: number | null, };

/**
 * The `live` extension field of a canvas screen (`live-contract.md` 4.4).
 */
export type LiveScreenField = { 
/**
 * Project ID.
 */
project: ProjectId, 
/**
 * Screen ID.
 */
screen: ScreenId, 
/**
 * State of the picture, or `null`.
 */
defaultState: StateId | null, 
/**
 * States.
 */
states: Array<IdTitle>, 
/**
 * Pattern(s).
 */
pattern: JsonValue | null, };

/**
 * A point of the canvas.
 */
export type Point = { 
/**
 * X.
 */
x: number, 
/**
 * Y.
 */
y: number, };

/**
 * `GET /api/live/<id>/canvas`: a canvas document in the existing project schema, with the
 * saved or seeded frame positions. `working` and `baseline` follow `src/spec.js` (kept as JSON
 * here; `typed/contracts.ts` types them on the browser side).
 */
export type CanvasDocument = { 
/**
 * The generated canvas definition.
 */
working: JsonValue, 
/**
 * The imported baseline (the saved one, or `working`).
 */
baseline: JsonValue, 
/**
 * Editor metadata: positions, `space: "frames-v1"`, selection, asset bindings.
 */
editor: CanvasEditor, 
/**
 * Revision of the saved project in the store (0 when not saved).
 */
revision: Revision, 
/**
 * True when the store has the project.
 */
saved: boolean, 
/**
 * Warnings of the generation.
 */
warnings: Array<string>, 
/**
 * Size of the definition in bytes.
 */
bytes: number, };

/**
 * Editor metadata of a canvas document.
 */
export type CanvasEditor = { 
/**
 * Frame position per screen.
 */
positions: { [key: string]: Point }, 
/**
 * Always `frames-v1`.
 */
space: string, };
