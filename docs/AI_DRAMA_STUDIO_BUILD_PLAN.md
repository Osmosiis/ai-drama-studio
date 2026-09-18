# AI Drama Studio — End-to-End Build Plan

## 1. Product goal

Build a **private internal AI content engine** that takes a raw story idea and automatically produces finished vertical drama videos in one or multiple parts, in any supported language, with strong continuity, minimal artifacts, and no manual editing after story submission.

The system must be built **around the blockers**, not around ideal assumptions.

That means the architecture must directly solve:

* character inconsistency
* scene drift
* multi-part continuity failure
* weak pacing
* subtitle timing issues
* voice inconsistency
* failed renders
* long-running job instability
* unnecessary full rerenders
* quality validation gaps

---

## 2. Product vision

User workflow:

1. Open app
2. Paste story idea or storyline
3. Choose language, style, and output mode
4. Click generate
5. System automatically:

   * plans story arc
   * splits into episodes/scenes
   * creates character/world memory
   * writes narration/dialogue
   * generates scene visuals
   * generates voices
   * creates subtitles
   * assembles video
   * validates output
   * repairs failed scenes
   * exports final MP4s

The only intended manual input is the original story prompt.

---

## 3. Non-negotiable build principle

**Every blocker must have a system-level solution.**

Do not build a thin prompt wrapper.
Do not build a one-shot generator.
Do not build a UI-first toy.

Build a **pipeline orchestration platform** with memory, validation, retries, and repair.

---

# 4. Core blockers and architectural solutions

## Blocker A: Character drift

Characters change face, outfit, age, or style between scenes.

### Build solution

Create a **Character Bible System**:

* generate a locked profile per character
* store canonical appearance traits
* store reference portrait assets
* store wardrobe presets
* store emotional range
* attach per-character generation metadata
* inject character bible into every prompt
* support scene-level regeneration using the same character memory

### Required capabilities

* character creation from script
* character reference generation
* canonical prompt composition
* continuity enforcement rules
* character consistency validator

---

## Blocker B: Environment drift

Rooms, houses, city, village, and mood change randomly across scenes.

### Build solution

Create a **World Bible System**:

* define recurring locations
* define environment visual traits
* define time-of-day and tone anchors
* store reusable environment prompts
* reuse location metadata across all scenes

### Required capabilities

* location extraction from story
* location templates
* recurring environment memory
* environment-aware scene prompt composer

---

## Blocker C: Story continuity failure across Part 1–6

The system forgets prior events, secrets, emotional states, or cliffhangers.

### Build solution

Create a **Series Memory Engine**:

* persistent story state
* per-episode state updates
* track known secrets
* track relationship changes
* track emotional state
* track unresolved conflicts
* carry state into future episode generation

### Required capabilities

* episode state snapshot
* story progression ledger
* continuity-aware script generation
* recap / cliffhanger continuity support

---

## Blocker D: Weak pacing

Story feels too long, too flat, or not TikTok-ready.

### Build solution

Create a **Story Planning Engine**:

* convert story into dramatic arc
* enforce hook/conflict/escalation/twist/payoff
* auto-compress or expand by target duration
* auto-create cliffhangers for multi-part mode

### Required capabilities

* duration-aware planning
* episode arc planner
* scene beat generator
* cliffhanger generator
* hook intensity scoring

---

## Blocker E: Weak multilingual output

Translation is literal and unnatural. TTS timing and subtitles drift.

### Build solution

Create a **Language Adaptation Layer**:

* translate for speech, not only text
* localize tone and expressions
* create TTS-safe script
* create subtitle-safe script
* preserve emotion across languages

### Required capabilities

* source script
* localized spoken script
* subtitle script
* per-language voice presets
* pacing-aware line segmentation

---

## Blocker F: Stiff visuals or slideshow feel

Stills without motion feel cheap.

### Build solution

Create a **Motion Director Layer**:

* automatic pan/zoom
* hold timing
* reveal zoom
* tension shake
* camera transition logic
* optional animated shots for key scenes

### Required capabilities

* motion planning per scene
* transition selection
* camera effect metadata
* scene timing-aware movement rules

---

## Blocker G: Voice inconsistency

Character voices change between parts.

### Build solution

Create a **Voice Casting Engine**:

* assign voice identity per character
* lock narrator voice
* preserve voice across all episodes
* adapt voice by language and tone
* support fallback narration-first mode

### Required capabilities

* voice mapping store
* narrator casting
* character voice assignment
* per-language fallback logic

---

## Blocker H: Failed renders require full rerun

One bad scene causes the whole project to restart.

### Build solution

Create a **Repair and Retry Engine**:

* rerender only failed scene
* reuse good scenes
* adjust prompt slightly on retry
* switch framing if needed
* retry by policy, not manually

### Required capabilities

* scene-level status tracking
* retry policies
* fallback prompt variants
* selective regeneration
* cached asset reuse

---

## Blocker I: No automatic quality control

User must manually inspect every render.

### Build solution

Create a **Validation Engine**:

* check output duration
* check subtitle presence
* check 9:16 format
* detect blank frames
* detect missing audio
* detect timing mismatch
* detect character inconsistency signals
* detect broken render files
* score scene validity
* trigger repair automatically

### Required capabilities

* validation rules
* scene quality score
* repair triggers
* pipeline pass/fail gates

---

## Blocker J: Job instability and long runs

Video jobs fail mid-pipeline and cannot recover.

### Build solution

Create a **Job Orchestration Layer**:

* asynchronous jobs
* resumable stages
* asset persistence
* stage-by-stage checkpoints
* progress tracking
* partial recovery

### Required capabilities

* queue-based execution
* status state machine
* persistent storage
* resumable workers
* event logs

---

# 5. Product requirements

## Functional requirements

### Story intake

* accept raw story text
* accept language selection
* accept output mode: short / episode / multi-part
* accept style preset
* accept duration target
* optionally allow “AI choose number of parts”

### Story planning

* generate structured story blueprint
* identify characters
* identify locations
* identify major plot beats
* break into episodes and scenes
* create hook and ending for each episode

### Continuity

* generate character bible
* generate world bible
* create series memory state
* preserve continuity across all parts

### Scripting

* generate narration
* generate dialogue
* generate emotional beats
* generate cliffhangers
* generate localized scripts

### Media generation

* generate reference portraits
* generate scene visuals
* generate motion plan
* generate voices
* generate subtitles
* generate final vertical video

### Validation and repair

* validate each scene
* validate final output
* rerender failed scene only
* preserve successful assets
* export only after passing gate

### Output

* final MP4 per episode
* scene asset archive
* subtitle file
* project metadata JSON
* continuity state record

---

## Non-functional requirements

### Reliability

* resumable pipeline
* persistent state between stages
* scene-level retries
* no full project rerun unless catastrophic

### Maintainability

* modular services
* clear domain separation
* JSON contract between modules
* config-driven prompt rules

### Scalability

* although internal-only, architecture should support many queued projects
* parallel scene generation
* asset caching
* reusable worker contracts

### Observability

* logs per stage
* project run history
* scene retry history
* validator output logs
* token/media cost estimates

### Performance

* support short generation first
* parallelize independent scene tasks
* cache reusable outputs
* incremental rebuilds only

---

# 6. Product scope

## In scope

* automated story-to-video pipeline
* one-input workflow
* multilingual output
* single and episodic generation
* character continuity
* validation and repair
* reusable internal UI
* strong orchestration

## Out of scope for early phases

* public multi-tenant SaaS
* collaborative editing
* marketplace or monetization
* complex manual timeline editor
* perfect lip-sync as default path
* live avatar-based speaking actors
* mobile app

---

# 7. Recommended architecture

## Frontend

Internal control panel for:

* create project
* submit story
* choose generation settings
* monitor job progress
* view episode status
* inspect validation
* download exports

## Backend

API + orchestration service responsible for:

* project management
* planning pipeline
* stage control
* validation triggers
* repair orchestration

## Worker system

Async workers for:

* story planning
* character/world bible generation
* scene prompt generation
* media generation
* TTS
* subtitle generation
* video assembly
* validation

## Storage

Need persistent storage for:

* projects
* episodes
* scenes
* characters
* locations
* generated assets
* subtitles
* validation logs
* retry history

## Pipeline model

Each project is a pipeline with stages:

1. intake
2. planning
3. continuity setup
4. script generation
5. media generation
6. audio generation
7. subtitle generation
8. assembly
9. validation
10. repair if needed
11. export

---

# 8. Suggested system modules

## Module 1: Project Manager

Handles:

* project creation
* project configuration
* job state
* status display
* export readiness

## Module 2: Story Brain

Handles:

* story normalization
* beat extraction
* arc design
* story compression/expansion

## Module 3: Episode Planner

Handles:

* number of episodes
* scene distribution
* hooks
* cliffhangers
* duration-aware pacing

## Module 4: Character Bible Manager

Handles:

* character extraction
* canonical traits
* reference prompts
* look consistency
* character asset tracking

## Module 5: World Bible Manager

Handles:

* location extraction
* recurring sets
* environment prompts
* scene setting consistency

## Module 6: Script Engine

Handles:

* narration
* dialogue
* emotional beats
* recaps
* localized adaptation

## Module 7: Prompt Composer

Handles:

* scene prompt building
* character/world injection
* framing and mood
* fallback prompt variants

## Module 8: Voice Casting Engine

Handles:

* narrator selection
* character voice mapping
* multilingual presets
* audio generation metadata

## Module 9: Motion Director

Handles:

* pan/zoom rules
* transitions
* hold timing
* camera rhythm

## Module 10: Subtitle Engine

Handles:

* subtitle-safe script
* TTS timing map
* burn-in layout
* caption segmentation

## Module 11: Media Generator

Handles:

* character portraits
* scene visuals
* optional animated shots

## Module 12: Video Assembler

Handles:

* scene ordering
* audio composition
* subtitle overlay
* motion effects
* export rendering

## Module 13: Validation Engine

Handles:

* scene checks
* final checks
* scoring
* failure detection

## Module 14: Repair Engine

Handles:

* rerender only failed outputs
* retry by rule
* preserve valid outputs
* trigger fallback variants

## Module 15: Series Memory Engine

Handles:

* plot state
* emotional state
* relationship state
* knowledge state
* unresolved conflict state

---

# 9. Data model requirements

## Project

Fields:

* id
* title
* source_story
* source_language
* target_language
* mode
* style_preset
* target_duration
* auto_parts_enabled
* status
* created_at
* updated_at

## StoryBlueprint

Fields:

* project_id
* summary
* premise
* tone
* dramatic_arc
* total_parts
* pacing_profile

## Character

Fields:

* id
* project_id
* name
* role
* age_range
* appearance_traits
* wardrobe_traits
* personality_traits
* emotional_profile
* voice_profile
* reference_asset_ids

## Location

Fields:

* id
* project_id
* name
* description
* visual_traits
* time_of_day_defaults
* recurring_usage

## Episode

Fields:

* id
* project_id
* part_number
* title
* hook
* ending
* status
* duration_target
* continuity_snapshot_id

## Scene

Fields:

* id
* episode_id
* scene_number
* beat_type
* scene_summary
* prompt
* fallback_prompt
* motion_plan
* audio_plan
* subtitle_plan
* status
* quality_score
* retry_count

## SeriesState

Fields:

* project_id
* current_episode
* known_secrets
* unresolved_conflicts
* relationship_states
* emotional_states
* wardrobe_states
* location_states

## Asset

Fields:

* id
* owner_type
* owner_id
* asset_type
* uri
* metadata
* version
* status

## ValidationResult

Fields:

* id
* owner_type
* owner_id
* checks
* score
* pass_fail
* failure_reason
* suggested_repair

---

# 10. End-to-end workflow

## Step 1: Intake

Input:

* title
* storyline
* language
* mode
* style
* duration

Output:

* project created
* pipeline started

## Step 2: Story planning

Output:

* story blueprint
* character candidates
* location candidates
* episode count
* episode arcs

## Step 3: Continuity setup

Output:

* character bible
* world bible
* initial series memory

## Step 4: Episode generation

For each episode:

* hook
* scene beats
* ending
* cliffhanger
* continuity-aware script

## Step 5: Scene planning

For each scene:

* narration/dialogue
* scene summary
* prompt
* motion plan
* voice mapping
* subtitle structure

## Step 6: Asset generation

Generate:

* character reference art
* location reference art
* scene visuals
* optional key animated shots

## Step 7: Audio

Generate:

* narration
* character lines
* music cue mapping

## Step 8: Subtitle generation

Generate:

* timestamped subtitles
* subtitle burn-in plan

## Step 9: Assembly

Assemble:

* scene sequence
* motion effects
* voice/audio/music
* subtitles
* export

## Step 10: Validation

Validate:

* duration
* audio sync
* subtitle presence
* file integrity
* scene completion
* continuity score

## Step 11: Repair

If validation fails:

* rerender only failing scenes
* reassemble
* revalidate

## Step 12: Export

Mark complete and store:

* final MP4
* subtitles
* project metadata
* logs

---

# 11. Phase-based build plan

## Phase 0: Foundation and contracts

### Goal

Set up architecture that prevents future rework.

### Deliverables

* project structure
* module boundaries
* JSON contracts
* database schema
* job state model
* config system
* prompt template structure
* stage enum and retry framework

### Requirements

* define all domain models
* define pipeline stages
* define worker interfaces
* define validation interface
* define scene status lifecycle

### Success criteria

* every later phase plugs into stable contracts
* no business logic trapped in UI
* no one-shot generation assumptions

---

## Phase 1: Control panel + project orchestration

### Goal

Build internal app shell and project lifecycle.

### Deliverables

* create project page
* settings form
* project list
* project detail page
* episode/scene status views
* job progress tracking
* logs/status display

### Features

* create project
* save config
* start generation
* view status
* retry failed job
* inspect stage outputs

### Success criteria

* can create a project and walk it through fake stages
* statuses persist correctly
* architecture supports async workers

---

## Phase 2: Story brain + episode planner

### Goal

Automate story structure and pacing.

### Deliverables

* story normalization
* beat extraction
* episode count logic
* scene distribution
* hook/cliffhanger generation
* duration-aware planning

### Features

* 30 sec short planning
* 60 sec episode planning
* multi-part planning
* story compression/expansion
* narrative arc generation

### Success criteria

* raw story becomes structured blueprint
* multi-part output has coherent progression
* pacing is platform-aware

---

## Phase 3: Character bible + world bible + series memory

### Goal

Solve continuity at the architecture level.

### Deliverables

* character extraction pipeline
* character bible generator
* world/location bible generator
* series state store
* episode continuity snapshots

### Features

* locked character profiles
* locked locations
* recurring wardrobe/state support
* emotional state tracking
* conflict tracking

### Success criteria

* later episodes inherit prior state automatically
* prompts can be continuity-aware
* continuity data is queryable and reusable

---

## Phase 4: Script engine + language adaptation

### Goal

Generate usable narration, dialogue, and localized scripts.

### Deliverables

* narration generator
* dialogue generator
* localized speech script
* subtitle-safe script
* recap/cliffhanger linking

### Features

* narration-only mode
* narration + dialogue mode
* dialogue-heavy mode
* per-language adaptation
* tone presets

### Success criteria

* generated scripts match duration goals
* dialogue tone is consistent
* localization preserves drama rhythm

---

## Phase 5: Prompt composer + scene planner

### Goal

Automate prompt engineering.

### Deliverables

* scene prompt builder
* framing rules
* mood rules
* motion plan generator
* fallback prompt variants

### Features

* continuity injection
* location injection
* camera shot selection
* emotional framing
* retry-aware prompt versioning

### Success criteria

* each scene has a structured prompt package
* retries use controlled alternatives
* prompts are not manually written

---

## Phase 6: Media generation pipeline

### Goal

Generate visuals with continuity-aware inputs.

### Deliverables

* character reference asset generation
* location reference generation
* scene asset generation
* asset persistence
* generation status tracking

### Features

* portrait generation
* scene still generation
* key-scene enhanced generation
* version tracking

### Success criteria

* pipeline can generate all scene assets
* assets are tied to scenes and reusable
* scene generation is independently retryable

### Phase 6.1 — Production scene still policy (strict default)

* **`SCENE_IMAGE_MODE=strict`** (default): missing OpenAI key when a real provider is required, OpenAI API errors, and failed raster validation are **hard failures** — no silent SVG placeholder. Structured codes: `provider_configuration_failure`, `provider_request_failure`, `provider_response_validation_failure` (surfaced in pipeline events, diagnostics, failed asset metadata).
* **`SCENE_IMAGE_MODE=fallback`**: SVG heuristic is allowed **only when `NODE_ENV !== production`** (local engineering). Production always behaves as strict for provider outcomes.
* **`SCENE_IMAGE_PROVIDER=heuristic`**: explicit opt-in to SVG placeholders (no API key required).

---

## Phase 7: Voice casting + audio pipeline

### Goal

Automate narrator and character audio.

### Deliverables

* voice map per project
* narrator assignment
* character voice assignment
* language-aware voice presets
* timing metadata output

### Features

* stable narrator voice
* stable character voices
* fallback narration-first mode
* audio duration tracking

### Success criteria

* voice identity remains consistent
* timing metadata feeds subtitles and assembly

---

## Phase 8: Subtitle engine + video assembler

### Goal

Build final video creation path.

### Deliverables

* subtitle segmentation
* burn-in logic
* motion effect application
* scene sequencing
* final MP4 export

### Features

* 9:16 formatting
* subtitle burn-in
* motion effects
* audio layering
* part-by-part export

### Success criteria

* pipeline produces a complete video
* final asset is TikTok-ready
* no manual video editing needed

---

## Phase 9: Validation engine + repair engine

### Goal

Remove human QC as much as possible.

### Deliverables

* scene validator
* final validator
* pass/fail scoring
* repair trigger system
* selective rerender flow

### Features

* blank frame detection
* subtitle presence check
* audio gap check
* duration check
* scene completion check
* repair only failed scene

### Success criteria

* failed outputs self-repair
* good outputs are preserved
* user is not manually inspecting every scene

---

## Phase 10: Optimization and production hardening

### Goal

Make the system solid and efficient.

### Deliverables

* caching
* cost estimation
* better retry policies
* checkpoint resume
* admin diagnostics
* performance improvements

### Features

* reusable assets
* resume interrupted jobs
* retry thresholds
* generation budget controls
* project duplication
* template presets

### Success criteria

* reliable long-form episodic generation
* efficient reruns
* stable internal operation

---

## Phase 11: Real render assembly (FFmpeg)

### Goal

Replace placeholder assembly with true rendered episode output.

### Deliverables

* FFmpeg runner with structured/safe args
* scene-segment render pipeline (`scene_still` + motion + audio + subtitles)
* episode concat pipeline to real `final_mp4`
* rendered-video validation gate (file/readability/duration/streams/resolution)
* persisted/versioned render artifacts (`scene_video`, `final_mp4`)
* checkpoint-friendly selective rerender behavior
* budget-aware assembly execution and events

### Features

* active-asset-only input resolution (`scene_still`, `audio_mix`, `subtitle_track`)
* motion-plan-driven visual movement (safe first set)
* burned-in subtitle path for creator-ready playback
* scene-segment reuse when material inputs unchanged
* concat retryability without full pipeline reset

### Success criteria

* assembly outputs a playable vertical MP4
* scene failures rerender selectively without restarting completed segments
* output is marked complete only after render validation passes
* repair/budget/diagnostics/checkpoint behavior remains active

---

# 12. Feature list by category

## Input and planning

* story submission
* language selection
* style selection
* duration mode
* auto-part splitting
* narration mode
* pacing profile

## Story intelligence

* story blueprint
* hook generation
* cliffhanger generation
* episode planner
* scene beat generation
* duration-aware compression

## Continuity intelligence

* character bible
* world bible
* series memory
* emotional continuity
* relationship continuity
* conflict continuity

## Content generation

* localized scripting
* scene prompts
* visual generation
* voice generation
* subtitle generation
* motion plans

## Assembly and export

* scene sequence assembly
* subtitle burn-in
* audio mix
* motion effects
* MP4 export
* per-episode export

## Reliability

* progress tracking
* validation
* repair
* retry policies
* selective rerender
* resumable jobs

## Internal usability

* dashboard
* project history
* episode history
* scene inspection
* logs
* export center

---

# 13. Enhancement roadmap

## Enhancement 1

Better episodic memory:

* stronger recap generation
* long-arc tension tracking
* betrayal/reveal score tracking

## Enhancement 2

Advanced motion:

* more cinematic transitions
* automatic reaction cut timing
* reveal zoom logic

## Enhancement 3

Enhanced visual control:

* wardrobe progression by episode
* emotional expression control
* more precise scene composition rules

## Enhancement 4

Selective animation mode:

* animate only high-value scenes
* confrontation scene enhancement
* reaction shot animation

## Enhancement 5

Stronger validator:

* face distortion heuristics
* duplicate frame detection
* scene emotion mismatch checks

## Enhancement 6

Content template packs:

* betrayal drama
* village-to-city drama
* romance conflict
* family inheritance conflict
* revenge arc

## Enhancement 7

Batch generation:

* generate multiple stories overnight
* preset-run automation
* content calendar queue

---

# 14. Cursor implementation instructions

Use these principles when asking Cursor to build:

## Instruction 1

Build each phase as a complete vertical slice with working contracts, not placeholder chaos.

## Instruction 2

Never hard-code logic into the UI.

## Instruction 3

Every generation artifact must be persistent and versioned.

## Instruction 4

Every stage must be resumable.

## Instruction 5

Every scene must be individually retryable.

## Instruction 6

Continuity must be stored, not inferred ad hoc each time.

## Instruction 7

Validation must happen before export complete is marked true.

## Instruction 8

Repair engine must preserve good outputs and rerender only what failed.

## Instruction 9

Prompt generation must be config-driven and structured.

## Instruction 10

Design for internal reliability first, model/provider swapping second.

---

# 15. Definition of done

The platform is successful when:

* user can input only a story and settings
* system can generate a short or multi-part video series
* continuity is preserved across episodes
* subtitles are burned in automatically
* audio and visuals are assembled automatically
* failed scenes rerender automatically
* final exports require no manual editing
* the system is modular enough to keep improving without rewrite

---

# 16. Final build order to give Cursor

Give Cursor the work in this exact order:

1. Foundation, schema, contracts, stage model
2. Internal dashboard and project orchestration
3. Story blueprint and episode planner
4. Character bible, world bible, series memory
5. Script engine and localization layer
6. Scene planner and prompt composer
7. Media generation pipeline
8. Voice and subtitle pipeline
9. Assembly pipeline
10. Validation and repair system
11. Hardening, caching, optimization
12. Real render assembly (FFmpeg scene segments + concat + validation)
13. Phase 12 — TikTok-native hooks, human audio performance, voice continuity, sound-design layer planning, sync validation (extends planning/script/audio/validation/repair/diagnostics; no orchestration redesign)

---

# 17. One-line summary for Cursor

Build a private internal AI drama video generation platform where story input is the only manual step, and the architecture is explicitly designed around continuity, validation, repair, and selective rerender so the system stays automated and reliable.

---

## Phase 12 — Story Hook + Human Audio + Character Speech Continuity

### Goal

Upgrade the platform from “technically complete AI story video generation” to TikTok-native story performance generation.

Phase 12 should make the system produce videos that:

hook within the first 1–3 seconds
sound human, not robotic
preserve character voice identity across unlimited episodes
support spoken output in multiple languages
include soundtrack and fitting background sound
keep audio, subtitles, and scene timing aligned for up to 60-second episodes
preserve existing orchestration, validation, repair, checkpoint, and budget behavior

This phase should build directly on the current architecture:

story planning
continuity system
script generation
audio generation
subtitle generation
assembly
validation
repair
checkpoint resume
budget governance

Do not redesign the orchestration platform. Extend it.

1. Why this phase exists

The platform already solves the core orchestration problems:

structured planning
series continuity
asset persistence
scene-level retryability
assembly
validation
repair
budget-safe execution

But the next blocker is engagement quality, especially for short-form TikTok storytelling.

The real product requirement is no longer just:

“generate a video”

It is:

“generate a short-form dramatic episode people will actually watch and listen to”

That means this phase must directly solve:

weak hooks
weak pacing
robotic voices
unstable character speech identity
poor multilingual speech adaptation
missing soundtrack/background sound
weak speech timing alignment
non-compelling 60-second story compression

These are all direct extensions of the existing blocker-first build plan: weak pacing, weak multilingual output, voice inconsistency, subtitle timing drift, and the need for strong continuity, validation, and repair.

2. Product objective

When a user submits a story, the system should be able to generate:

1 short episode
or many serialized episodes

with:

preserved characters
preserved voices
spoken dialogue and narration
hook-first TikTok pacing
per-language adaptation
emotional soundtrack and ambient background sound
final assembly synchronized to actual spoken content

This must work without adding manual editing as a normal requirement.

3. Non-negotiable design principles
A. Audio-first storytelling

The spoken story should drive the video.
Visuals support the audio, not the other way around.

B. Hook-first planning

Every episode must begin with a high-curiosity opening beat.
Do not allow flat intros.

C. Character speech continuity

The same character must sound like the same character across all episodes and languages where possible.

D. Speech-aware multilingual adaptation

Do not do literal translation only.
Generate spoken-language-safe variants.

E. Sound design is part of the story

Background music and ambient sound are not optional polish.
They are part of emotional delivery.

F. Preserve architecture

Do not bypass:

contracts
active assets
validation
repair
checkpoints
budget controls
diagnostics
4. Phase 12 scope
In scope
TikTok hook engine
story pacing templates for 30–60 second episodes
speech markup / delivery shaping layer
stronger character voice continuity
multilingual speech adaptation
soundtrack selection
ambient/background sound layering
audio sync and timing hardening
validation for speech/audio quality
repair routing for hook/audio/sync failures where possible
Out of scope for this phase
full lip-sync face animation
real mouth movement generation
live actor avatars
karaoke-style word-level subtitle animation
music composition from scratch
advanced dubbing with emotion-preserving cross-language voice cloning
5. New blocker set for this phase
Blocker K: Weak first 3 seconds

Story opens too slowly and loses attention.

Build solution

Create a Hook Engine:

generate a high-curiosity opening beat
enforce hook intensity before setup
support multiple hook templates by genre
validate that the first spoken line is short, tense, and attention-grabbing
Blocker L: Robotic audio delivery

TTS sounds flat, rushed, or synthetic.

Build solution

Create a Human Delivery Layer:

add speech markup / prosody shaping
inject pauses, emphasis, intensity, and pacing
map emotional state to delivery style
preserve metadata so validation can reason about expected delivery
Blocker M: Character voices drift across episodes

The same character sounds different from one episode to another.

Build solution

Create a Speech Identity Layer:

persistent voice profiles per character
narrator voice persistence
language-aware voice fallback mapping
continuity-aware voice casting rules
Blocker N: Translation sounds unnatural when spoken

Literal translation breaks drama and subtitle timing.

Build solution

Create a Speech Localization Layer:

spoken-script variant
subtitle-safe variant
pacing-aware line segmentation
language-specific dialogue shaping
emotional tone preservation
Blocker O: No soundtrack / ambient world

Voice-only output feels empty and low quality.

Build solution

Create a Sound Design Layer:

per-scene soundtrack selection
ambient loop selection
tension/sadness/reveal mood mapping
low-volume safe mixing under dialogue
Blocker P: 60-second episodes feel rushed or dead

Stories either drag or collapse under duration pressure.

Build solution

Create a Short-Form Performance Planner:

strict episode time budgeting
voice-driven scene duration
30s / 45s / 60s pacing templates
cliffhanger-safe endings
6. Phase 12 module plan

Add these new modules.

Script / planning side
backend/src/story-performance/hook-engine.ts
backend/src/story-performance/pacing-templates.ts
backend/src/story-performance/validate-hook.ts
Audio shaping side
backend/src/audio-performance/speech-markup.ts
backend/src/audio-performance/emotion-delivery-map.ts
backend/src/audio-performance/voice-profile-resolver.ts
backend/src/audio-performance/soundtrack-selector.ts
backend/src/audio-performance/ambient-selector.ts
backend/src/audio-performance/audio-layer-plan.ts
Validation side
backend/src/validation/validate-audio-performance.ts
backend/src/validation/validate-hook-performance.ts
backend/src/validation/validate-sync-quality.ts
Optional repair helpers
backend/src/repair/repair-hook-routing.ts
backend/src/repair/repair-audio-performance.ts

These should plug into the existing contracts-and-workers architecture, not bypass it. The system architecture already expects contracts everywhere, stage-based orchestration, and selective repair driven by persisted artifacts.

7. Functional requirements
7.1 Hook Engine
Goal

Generate TikTok-style openings that hook within 1–3 seconds.

Requirements
produce a dedicated hook line for each episode
enforce hook before setup
support templates such as:
betrayal
fear
suspense
forbidden secret
revenge
family conflict
keep hook concise
ensure first spoken line is compatible with TTS pacing
allow cliffhanger connection from previous episode
Example outcome

The first spoken line should sound like:

“He trusted the wrong person.”
“The message came from her dead phone.”
“She should never have opened that door.”

Not:

“This is a story about…”
Success criteria
hooks are shorter
hooks are stronger
hooks are spoken naturally
opening beat is validated before scene generation continues
7.2 Short-Form Pacing Templates
Goal

Force story structure to match short-form viewing behavior.

Required templates
30-second short
45-second short
60-second episode
serialized episode with cliffhanger ending
Required structure

For 60s, default to:

Hook
Setup
Tension build
Escalation
Reveal/payoff
Cliffhanger or loop
Requirements
duration-aware scene allocation
audio-driven timing budgets
no overlong exposition
high-pressure last 10 seconds
cliffhanger-safe ending in serial mode

This extends the original build plan’s duration-aware planning, episode planner, and hook/cliffhanger generation requirements.

7.3 Human Delivery Layer
Goal

Make spoken output sound intentional and emotional, not flat.

Requirements
convert script lines into speech-marked lines
support metadata such as:
pause length
emphasis
pace
emotional intensity
whisper/fear/anger/sadness tone tags
preserve structured delivery metadata for validation/debugging
allow per-language delivery shaping
Output

Per spoken segment, store fields like:

spokenText
deliveryMarkup
emotion
pace
intensity
pausePlan
Success criteria
speech includes natural pauses
emphasis lands on important words
pacing does not feel uniformly robotic
7.4 Character Speech Continuity
Goal

Preserve voice identity across episodes.

Requirements
store persistent voice profile per character
store narrator voice profile separately
resolve voice profile by:
character id
target language
tone
fallback provider/model
keep same voice when continuing episodes
only change voice when policy or language fallback requires it
Voice profile should include
voiceId
provider
model
language
paceBaseline
pitchBaseline
styleTags
fallbackVoiceIds

This directly extends the original Voice Casting Engine goal of preserving voice identity across episodes and adapting by language and tone.

7.5 Multilingual Speech Adaptation
Goal

Make spoken dialogue work naturally in other languages.

Requirements
generate:
source script
spoken localized script
subtitle-safe localized script
preserve dramatic meaning
preserve timing awareness
preserve character tone
avoid literal translation when it sounds unnatural aloud
support per-language punctuation/pause conventions
Success criteria
dialogue sounds like speech, not text translation
subtitles remain readable
timing drift is reduced

This directly continues the existing language adaptation requirement in the build plan.

7.6 Soundtrack + Ambient Audio Layer
Goal

Add emotional and environmental sound under the voice track.

Audio layers
voice track
soundtrack/music bed
ambient/background sound
Requirements
select soundtrack by emotion and scene type
select ambient sound by environment:
street
room
rain
phone-static
night tension
crowd
silence pressure
keep voice priority above all other layers
store selected soundtrack/ambient ids in scene or audio metadata
mix safely during audio generation or final assembly, depending on current architecture
Success criteria
videos feel less empty
mood is reinforced
background sound does not overpower voice

This extends the original requirement that audio composition, final video assembly, and TikTok-ready output be part of the core system.

8. Data model additions

Add or extend structured fields.

Character voice profile

Either extend Character.voice_profile or create stronger typed metadata for:

provider
model
canonical voice id
fallback voices by language
style and emotion defaults
Scene audio performance metadata

Extend scene/audio metadata to include:

hookType
hookScore
spokenScript
subtitleScript
deliveryMarkup
emotionTag
paceTag
soundtrackCue
ambientCue
audioLayerPlan
targetSpeechDurationMs
Validation metadata

Persist:

hook validation result
speech naturalness proxy checks
sync validation result
soundtrack presence
ambient presence
voice consistency result
9. Pipeline placement

Do not create a brand new major pipeline stage unless needed.

Preferred approach:

extend existing planning, script_generation, audio_generation, validation, and repair stages
Recommended placement
Hook generation → planning/script generation boundary
Speech markup → audio generation input preparation
Voice profile resolution → audio generation
Soundtrack/ambient planning → audio generation
Hook/audio/sync validation → validation stage
Targeted fixes → repair stage

This stays aligned with the canonical pipeline stage model instead of fragmenting orchestration.

10. Validation additions
Hook validation

Validate:

hook exists
hook is short enough
hook appears in the first spoken segment
hook line is tension-bearing
setup does not crowd out first 3 seconds
Audio performance validation

Validate:

actual waveform present
speech not mostly silent
speech rate within range
long dead-air not present
soundtrack/ambient present when required
voice metadata matches intended character
Sync validation

Validate:

subtitle timing matches spoken duration
scene duration is compatible with audio duration
assembly output does not visibly overrun or underrun speech timing
per-scene output stays within episode budget

These all extend the original Validation Engine responsibilities around output duration, timing mismatch, missing audio, and pass/fail gates.

11. Repair behavior
Hook failure

If hook fails validation:

rerun hook generator
optionally rerun script generation for opening scene only
preserve later scenes if still valid
Voice continuity failure

If character voice mismatches:

rerun voice profile resolution
regenerate audio scene only
do not rerender images unnecessarily
Soundtrack/ambient failure

If background layer missing or too loud:

rerun audio mix only
preserve voice track when possible
Sync failure

If timing mismatch occurs:

rerun subtitle generation or audio generation depending on root cause
rerun assembly only after repaired inputs validate

This matches the architecture’s selective rerender model, where only failed substeps should re-enter the pipeline.

12. Observability and diagnostics

Add compact metrics to existing diagnostics.

New diagnostics
hook failure count
hook score distribution
voice continuity mismatch count
soundtrack layer usage distribution
ambient layer usage distribution
speech rate warnings
sync mismatch warnings
language/voice fallback frequency
Operator questions this should answer
are openings strong enough?
are voices drifting?
are audio layers being added reliably?
are multilingual scenes degrading quality?
are 60-second episodes over budget?
13. Phase 12 implementation order

Give Cursor this order:

Hook engine
Pacing templates
Voice profile resolver
Speech markup / delivery layer
Spoken-localization layer
Soundtrack selector
Ambient selector
Audio layer plan integration
Hook/audio/sync validation
Repair routing additions
Diagnostics additions
UI visibility for hook/voice/audio layer status
14. Recommended internal subphases
Phase 12.1 — Hook + pacing

Build:

hook engine
pacing templates
hook validation
opening-scene repair support
Phase 12.2 — Human delivery + voice continuity

Build:

speech markup
emotion delivery mapping
character voice profile resolution
multilingual voice fallback logic
Phase 12.3 — Sound design + sync validation

Build:

soundtrack selector
ambient selector
audio layer plan
stronger sync validation
repair for soundtrack/sync failures

This is the safest way to reach the goal in phases while still solving the blockers instead of dodging them.
