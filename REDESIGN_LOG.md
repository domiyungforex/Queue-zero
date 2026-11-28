# REDESIGN_LOG — Site-wide UI/UX redesign (2026-11-28)

Branch: `feat/redesign-2026-11-28` (based on `fix/audit-2026-11-28` / PR #23).
Scope: visual and flow redesign ONLY. No business logic, server actions, data
fetching semantics, routes, or copy meaning were changed. All existing
functionality and test behaviour preserved (see Verification).

## Colour palette — UNCHANGED (law)

No colour was added, removed, or altered in meaning. Every colour used by the
redesign already existed in the codebase. The preserved tokens:

- `--tm-primary` / brand orange: `#ff6b2b`
- Brand gradient: `linear-gradient(135deg, #ff6b2b 0%, #ff4765 100%)`
- Coral: `#ff4765`
- Loader orange (existing QrLoader): `#ff5c1a`
- Deep orange shade (existing): `#d94b14`
- Canvas / warm cream: `#fffaf7` (family: `#fff8ef`, `#fff0e8`, `#fff7ef`, `#ffd9ca`, `#ffd2bf`)
- Ink: `#111318` (family: `#17130f`)
- Muted text: `#73788a` (family: `#626975`)
- Border: `#eee7e3`
- Panels: `#ffffff`
- Skeleton tones: `#f1e8df`, `#eadbce`
- Queue-console deep green surfaces remain as-is via the existing global
  classes (`#173e31` family in globals.css); the redesign restyled layout
  around them, not their colours.
- Typography: Sora (Variable) remains the single font. Only scale, weight,
  letter-spacing and spacing rhythm were refined.

Verification of the above: an automated scan of every hex value ADDED by this
redesign's diff shows only values from this pre-existing set.

## The loader

- NEW `components/ui/brand-loader.tsx` — `BrandLoader({ label, fullScreen })`.
  The befitting app loader: the "TuRnMaRk" wordmark in Sora (ink, weight 800,
  tight tracking), a thin orange-gradient shimmer beneath it, and an inline
  SVG queue ticket — rounded ticket outline, perforated dashed divider, stub
  lines, and three queue dots with an orange pulse that travels dot-to-dot
  (people moving up the queue) while the ticket gently pulses. Cream stage
  (`#fffaf7`) when `fullScreen`. `role="status"` with an aria-label; the
  artwork is decorative (`aria-hidden`). All motion is disabled under
  `prefers-reduced-motion`.
- `app/loading.tsx` now renders `BrandLoader fullScreen` — the app-startup /
  route-transition moment is branded, never a blank spinner.
- The existing `QrLoader` remains for in-context loading (auth, compact).
- Layout-shaped skeletons extended (pattern started in PR #23):
  `ListSkeleton` and `PanelSkeleton` added to `components/ui/loading.tsx`;
  new route loaders for `app/dashboard/academic`, `…/assignments`, and
  `app/submit/[token]` (a centred guest-card skeleton on cream); bookings
  loader gained list rows beneath its existing heading/stats skeleton.
  Dashboard, marketing, and auth loaders were already layout-shaped and kept.

## Layout & spacing system

- One appended, delimited layer at the end of `app/globals.css`
  ("Redesign 2026: loader, flow primitives, rhythm") refines spacing,
  typography, radius, and shadow ONLY for `.page-heading`, `.panel-heading`,
  `.panel`, `.stat-card`, `.metrics-grid`, `.section-toolbar`,
  `.workspace-main`, `.empty-state` — no colour declarations.
- Shared flow primitives in NEW `components/ui/flow.tsx`, used across
  academic, dashboard, and public flows:
  - `Breadcrumbs({ items })` — `nav[aria-label="Breadcrumb"]`, chevron
    separators, last item `aria-current="page"`.
  - `StepIndicator({ steps, current })` — completed steps get the orange
    gradient fill + check, the current step an orange ring with
    `aria-current="step"`, upcoming steps muted; connector line; labels
    always visible.
  - `StickyActionBar({ children })` — sticky bottom action bar (white 88% +
    backdrop blur, `#eee7e3` top border, safe-area padding) so the primary
    action on long forms/pages is always reachable.
- `.tm-fade-up` utility: gentle opacity/translate entrance for content.
- Consistency rules applied everywhere: eyebrow → heading → description
  page headers (`PageHeading`), sections introduced by `.section-toolbar`,
  stats in `.metrics-grid` of `StatCard`, statuses always via `StatusPill`,
  empty lists always via `EmptyState` with a clear next action.

## Flow changes per section

### Academic (priority)
- Overview: breadcrumbs; stats unified on `.metrics-grid`; "Quick actions"
  and "Recent Assignments" sections with toolbars; recent list uses
  `StatusPill`; an `EmptyState` with "Create Assignment" replaces the
  previous render-nothing empty case.
- Assignments list: breadcrumbs; dashboard cards on the shared system —
  off-palette emerald/amber/blue status chips replaced by `StatusPill`,
  orange hover border, chevron affordance on "Review & Grade", filtered-empty
  state is now the shared `EmptyState`.
- Assignment detail + submission reviewer: breadcrumbs to the assignment;
  reviewer is a clear two-zone layout (submission list sticky on desktop,
  review panel beside it), statuses via `StatusPill`, empty submissions via
  `EmptyState`, and the grade actions sit in a sticky bottom bar. (Data
  rendered is unchanged — the identity/answers data fix lands separately.)
- Guest submission (`/submit/[token]`): a `StepIndicator` —
  Verify identity → Answer → Submit → Done — driven entirely by the
  portal's existing state (verified student, submitting flag, receipt);
  cards converted to `.panel` rhythm; the receipt view is styled as the
  "Done" step. Form logic untouched.
- Assignment wizard: step header restyled onto the palette (completed steps
  were emerald; now cream/coral matching `StepIndicator` visuals) and the
  Previous/Next footer is a sticky bottom bar. The header keeps its
  click-to-jump behaviour, so it was restyled rather than swapped for the
  shared component.
- Student portal: breadcrumbs, shared `EmptyState`, orange card hover;
  submission editor's submit button sits in a sticky bottom bar.
- Gradebook, earnings, referrals, integrity, question-bank: breadcrumbs and
  shared empty states (original sentences preserved verbatim); gradebook
  status via `StatusPill`. Attendance/course detail pages gained
  breadcrumbs above their existing headings.

### Dashboard
- Home: "Jump back in" quick-action cards (Queues, Bookings, Academic,
  Attendance) between the stat row and "Your queues"; the hand-rolled empty
  state replaced by shared `EmptyState`.
- Queues: list header is now `PageHeading`; console page uses breadcrumbs,
  `.notice` banners, and `.panel` detail cards (Call Next was already the
  gradient primary via globals); new/edit/QR pages gained breadcrumbs and
  headings; the queue form's submit sits in a `StickyActionBar`.
- Bookings: `PageHeading`, filter form and table on `.panel`, off-palette
  inline hexes aligned to the frozen tokens, a page-level `EmptyState`
  when there are no bookings and no filters; settings page breadcrumbed.
- Billing: current-plan chip and history chips via `StatusPill`, usage via
  `StatCard`, history as `.panel` + `.panel-heading` with a shared
  `EmptyState`. Paystack copy untouched.
- People, customers, units, services: `PageHeading`, `.panel` cards,
  `StatCard` tiles, shared empty states; team form submit in a
  `StickyActionBar`. Settings/locations/team/analytics/notifications were
  already on the shared system and were left alone.

### Marketing
- One appended block in `components/marketing/site.module.css` (hexes drawn
  only from that file's existing palette): a uniform 88px section rhythm,
  unified card hover/lift across product, audience, and step cards, and the
  closing band now carries the brand gradient with a flipped white action.
- Home markup intentionally unchanged — it already implements the target
  hierarchy and its labels/hrefs are test-asserted; all gains are via CSS.
- Pricing: an assurance strip under the plans (secure Paystack upgrades,
  no app downloads, start free — wording sourced from existing copy);
  plans toggle gained `aria-pressed` and an orange active shadow. Plan
  data, order, and amounts untouched.
- Help: guide cards moved to a dedicated grid system (icon chip, chevron
  link pinned to the card foot; hrefs/labels verbatim) and the closing CTA
  became a gradient "Still stuck?" contact band.
- Contact: matching eyebrow added, contact meta restyled, the form is now a
  white card whose focus ring is the brand orange (replacing a leftover
  purple override). Fields, names, and validation untouched.
- About/features/how-it-works/solutions/privacy inherit the system fixes:
  subpage headline emphasis is brand orange everywhere, step cards are
  uniform flex columns with pinned links, prose links styled, FAQ gained a
  +/– affordance. Team page keeps its honest empty state (no invented
  profiles) on a palette-native card.

## Verification (coordinator, on the full branch)

- ESLint (`eslint .`): 0 errors; 4 warnings, all pre-existing in untouched
  lines (3× `no-img-element`, 1× unused var in the wizard).
- Typecheck (`tsc --noEmit`): PASS (one tuple-typing fix in
  `app/dashboard/units/[unitId]/page.tsx` was needed and applied).
- Vitest: 711 passed, 1 skipped, 2 failed — identical to the pre-redesign
  baseline; the 2 failures are the known pre-existing ones
  (`organization-navigation.test.tsx`, `school-exports.test.ts`). No new
  failures.
- Production build (`next build`): PASS.
- Colour audit: every hex added by the diff belongs to the pre-existing
  palette listed above.

## Unified toast feedback (2026-11-28, follow-up)

The owner asked that "the entire site should have befitting success and
error messages pop up where necessary." One toast system now serves every
area; scattered inline outcome banners and one ad-hoc local toast were
retired in its favour.

### System

- `lib/ui/toast-store.ts` — pure queue logic (no React): per-kind default
  durations (success 4s, info 5s, error 6s), a stack cap of 3 with the
  oldest dropped, record creation and dismissal. Unit-tested in
  `tests/unit/toast-store.test.ts` (6 tests).
- `components/ui/toast.tsx` — `ToastProvider` (mounted once in
  `app/layout.tsx`) + `useToast()` returning a small stable API:
  `toast.success(message, opts?)`, `toast.error(...)`, `toast.info(...)`,
  `toast.dismiss(id)`; `opts` supports `description`, `duration`, and an
  `action` ({ label, onClick }, e.g. "Open class attendance"). Cards are
  `role="status"` (success/info) or `role="alert"` (error), keyboard
  dismissible (focusable close button), pause on hover/focus, auto-dismiss,
  stacked max 3. Desktop: bottom-right stack; mobile: bottom sheet above
  the safe-area inset. `useToast()` outside the provider degrades to a
  no-op so components rendered standalone (unit tests, embeds) never throw.
- Design: white panel, ink `#111318` text, `#eee7e3` border, 16px radius,
  the panel shadow pair — all existing tokens. The icon chips reuse the
  `StatusPill` tone pairs exactly: success `#e6f8ee`/`#23714a`, error
  `#ffe9e7`/`#97453f`, neutral info `#eef0f6`/`#62687e`; the action link is
  brand orange `#ff6b2b`. Styles live in the redesign layer of
  `app/globals.css` (`.toast-*`), entrance respects
  `prefers-reduced-motion`. No new colours, no new dependencies.

### Wired flows (success and failure both toast)

- Academic — submission reviewer: grade save, return-for-correction,
  publish assignment, similarity run (replaces the inline message line).
  Assignments dashboard: share link (incl. copied state), archive/restore,
  delete (replaces the feedback notice; the share-link panel itself stays).
  Assignment wizard: save/publish/update failure and success (success
  fires before navigating to the assignment), document upload, smart
  ingest and autofill failures. Guest submission portal: identity
  verification failure, file upload success/failure, Paystack start
  failure, submission failure (replaces the page-bottom error block; the
  receipt screen remains the success state). Student submission editor:
  upload success/failure and submit failure (receipt screen remains).
- Dashboard — staff queue console: every queue operation outcome (Call
  Next, complete, recall, no-show, cancel, pause/open/close) toasts from
  the server's own message, success or error by `ok`. Queue create/edit:
  the existing `?saved=` redirect now pops a success toast on the queue
  page (`QueueSavedToast`) instead of a static banner. Bookings: staff
  table check-in / cancel / no-show and the booking settings save.
  Billing: checkout and manage-subscription failures. Team: invitation
  revoke result.
- School — `SchoolForm` results (add faculty/department, create course,
  open/close/revoke class controls; a class-session success carries the
  "Open class attendance" toast action), create-class-session failure
  (success already navigates, with a toast), roster import result,
  course audience save, and the student-management workspace (its local
  one-off toast was replaced by the unified one for correct-student,
  delete-student and add-student outcomes).
- Marketing — contact inquiry form: submission failure toasts (success
  still redirects to the thank-you page, which is the outcome screen).

### Deliberately left inline

- Field-level validation stays with its fields: the assignment wizard's
  validation summary and per-field errors, the queue form's error summary
  (it focus-manages invalid fields) and per-field errors, and the roster
  CSV file-read errors next to the file input.
- Persistent states are not transient outcomes: the staff console's
  live-connection warning and its retry-confirmation banner, the guest
  portal and student editor receipt screens, in-modal form feedback in
  the student-management modals (the modal outcome itself toasts on
  success), the roster import preview panel (a workflow step, not a
  message), and the contact thank-you page.

## Create class session redesign (2026-11-28, follow-up)

The owner's mobile screenshot showed the create-class form's datetime
inputs bleeding past the card edge and one long flat scroll with no
grouping. `CreateClassForm` (components/school/forms.tsx, rendered on the
course page) was restructured — layout, flow and feedback only; every
field name, value, default and the `manageSchool` payload are unchanged,
and the live "This session" summary aside is kept.

- **Containment fix:** the schedule fields now sit in a dedicated
  `.school-schedule-grid` whose cells carry `min-width: 0`, and
  `datetime-local` inputs are pinned to `width: 100%; min-width: 0;
  max-width: 100%; box-sizing: border-box`. The old `fieldset`/`legend`
  structure (legends resist shrinking and were part of the overflow) is
  replaced by semantic `<section>` cards. Grid is 2 columns on desktop,
  one stacked column at ≤640px.
- **Four numbered section cards** (cream `#fffaf7` panels, `#eee7e3`
  borders, orange number chips in the existing palette): 1) Session —
  title; 2) Schedule — start / closes / end / late-after; 3) Verification;
  4) Location. Each header carries a one-line helper explaining the choice.
- **Verification mode is now radio tiles**, not a dropdown: real
  `verification_mode` radios (STANDARD / VERIFIED, same names and values)
  rendered as selectable cards with title, "Default" badge and a plain
  description; the selected tile gets the brand-orange border and tint.
- **Location** is its own section: the geofence checkbox is now a
  switch-style toggle (orange when on) with a plain-language explanation
  of what students will experience; coordinates/radius fields unchanged.
  The browser `alert()` calls for geolocation failures became error
  toasts from the unified toast system.
- **StickyActionBar** (shared flow primitive) now carries Cancel (back to
  the courses list) and the primary "Create class & open attendance"
  button, so the action is always reachable. The form's
  `overflow: hidden` was removed so the sticky bar can actually stick;
  on mobile (≤950px, where the dashboard bottom nav is fixed) the bar
  floats above the nav with an 84px + safe-area bottom offset, panel
  border, radius and shadow; the dashboard shell's existing 76–85px
  bottom padding keeps the form itself clear of the nav. Submit feedback
  was already toast-based (success toast + navigate to the session;
  failure toast with the server's message).

## Fluorescent nav & footer, profile menus, Settings hub (2026-11-28)

Four owner requests in one pass, all built from the existing brand
gradient (`linear-gradient(135deg, #ff6b2b, #ff4765)`) — the fluorescent
feel comes from saturation plus layered glow shadows of those two
colours; no new hues, and text stays ink-on-light (white only on the
full gradient itself).

### Fluorescent treatment
- Dashboard: `--dash-gradient` / `--dash-glow` tokens added to the shell.
  Mobile top bar gains a glowing gradient hairline and a brand
  drop-shadow; the desktop header card gets a gradient border (layered
  padding-box/border-box backgrounds) and a soft orange ambience shadow;
  the workspace icon tiles (header + switcher summary) are now full
  gradient with glow; the sidebar's active link and wordmark glow; the
  desktop footer is divided by a glowing gradient rule.
- Mobile bottom bar: a glowing gradient hairline across the top, and the
  active tab gets a glowing gradient indicator pill above its icon plus
  an icon drop-shadow glow (label stays deep-orange on the soft tint for
  contrast).
- Marketing: the nav pill gets the same gradient border + ambience, the
  primary action's glow is intensified, desktop links gain a glowing
  gradient underline on hover, and the mobile menu panel gets the
  gradient border. The footer gains a vivid 4px gradient band with
  layered glow at its top, a glowing gradient divider above the bottom
  row, and coral link hovers.

### Profile icon and dropdowns
- The mobile account button is now an initials avatar on the brand
  gradient with a white ring, gradient ring and glow (a Clerk photo, when
  present, keeps the same ring/glow). The sidebar's collapsed "T" tile
  and switcher tiles match the system.
- The workspace switcher and profile menus are one panel system:
  floating 20px-radius panels with a faint gradient border, deep soft
  shadow plus orange ambience, and a small fade/slide entrance
  (disabled under `prefers-reduced-motion`). Switcher rows keep their
  icon tiles and show the active workspace with a gradient check chip;
  row sub-text and the switcher summary's context line now wrap to two
  lines instead of truncating ("Owner · Organization Portal" fits). The
  profile menu gains a header block — avatar, name, email, and
  workspace · role. The desktop header switcher keeps the shared
  dropdown control but its Switch button is now gradient with glow.
- Item hovers are tinted (soft orange for links, danger tint for
  sign-out) with short transitions.

### "More" removed — Settings is the hub
- The mobile bottom bar is now four tabs for education workspaces
  (Home / Classes / Attendance / Students), evenly spaced via auto-flow
  columns; the business bottom bar likewise drops its "More" popover
  (its destinations remain in the drawer/sidebar navigation).
- Everything the More page held moved into Settings: workspace summary
  card (already there), then Manage (Reports, Team members, Billing),
  then Account (Help & Support, Privacy Policy), then the existing
  workspace-details forms, then the sign-out zone. `/dashboard/more`
  now redirects to `/dashboard/settings` (the settings owner guard
  bounces non-owners home, as before), so no bookmark dies. Settings is
  reachable from the profile menu ("Workspace settings"), the desktop
  sidebar, and this hub. The education-pages test was updated to assert
  the redirect and the hub content in its new home.

### Sign out redesigned
- In Settings, sign-out is a full-width action, separated from the link
  lists by a divider zone: logout icon, "Sign out" label, 52px height,
  danger-tinted background (`#ffe9e7` / `#97453f`, the StatusPill error
  tones) with stronger hover/press tints. `AuthNavigation` gained a
  `signOutVariant="full"` for this; its default button (header and
  profile menu) now also carries the logout icon and a danger-tint
  hover, so every sign-out reads the same. Clerk behaviour unchanged.
