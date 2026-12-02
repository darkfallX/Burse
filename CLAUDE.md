# Burse: project rules

Spec: `BURSE-SPEC.md`. Contest state: `HACKATHON.md`. Decisions: `docs/DECISIONS.md`.

## Positioning
- Global education, not one country. Demo names and copy stay neutral: no Enugu, NG, Naira or ₦, and no JSS/SSS. Use "Year 7", "Exams", "University". Amounts are in USD, with fUSD shown where the chain is involved. This overrides the spec's copy line about ₦.
- The demo child is Amara. The demo schools are "Crown Secondary School (demo)" and "Lakeside University (demo)".

## Visual direction: C · Instrument (picked 2 Dec 2026, from the taste interview)
Concept: **a calm control panel for an eighteen-year trust.** It is the app itself, not a brochure. Quiet luxury in the Apple sense: one warm accent, round and friendly lettering, and soft pill shapes. The Last Key and the eighteen-year lanes are the brand objects.

The source mockup is `docs/design/directions.html`, class `.C`.

### Colour (tokens)
| Token | Light | Dark |
|---|---|---|
| `--bg` | #ffffff | #0e0e0e |
| `--panel` | #f6f6f4 | #171717 |
| `--chip` (raised surface) | #ffffff | #1e1e1e |
| `--ink` | #171717 | #f0f0ee |
| `--muted` | #707070 | #9b9b98 |
| `--line` | #e8e8e5 | #262626 |
| `--accent` (brass) | #b07a1f | #e0a94b |
| `--accent-soft` | #f6ecda | #2a2114 |
| `--ok` (paid, live) | #1d7a46 | #5fcf8f |
| `--bad` (refused) | #b3261e | #ff8a80 |

- Light comes first; both themes are fully designed. Follow the system setting, with a manual toggle.
- **Brass is only for keys and key state:** Last Key sheets, lit hash chains, "unused" and "sealed" badges, and the upcoming cells in the lanes. Green and red carry meaning only (money reached a school, or something was refused). Everything else is ink on white or warm grey.
- Never use purple, gradients or glows.

### Type
- **Varela Round** for the brand, headings and panel titles, at weight 400. Round and friendly; size makes the hierarchy, not weight.
- **Figtree** (400 to 700) for the interface and body text.
- **JetBrains Mono** for hashes, the journal, generation labels and transaction links.
- Numbers always use `font-variant-numeric: tabular-nums`.

### Shapes
- Pills (999px) for buttons, segmented navigation, badges and the mode indicator.
- Panels use a 26px radius, stat tiles 20px and slips 18px.
- No drop shadows, except a 1px hint on the selected segment.
- A Last Key "slip" has a dashed border. It is the printed paper.

### Layout
- A top bar holds the brand dot, the segmented navigation (Trust · Payments · Playbook · Agent · Try), and the mode light on the right ("Normal mode · testnet"). The light turns brass for Classical Sunset and red for Q-Day mode.
- On desktop, a 300px Last Keys column sits on the left. On the right are the stat tiles (4 across, 2 on a phone), the lanes panel for ages 10 to 27, and the agent journal.
- Density is balanced: the densest of the three directions, but with room between panels (18px gaps, 20–22px padding).
- On phones the layout is designed, not squeezed. There is one column, the stat tiles go 2 across, the lanes scroll sideways inside their panel, and the navigation segments wrap or scroll. The page itself never scrolls sideways. Side gutters are 16px.

### Motion (expressive, but it always means something)
- When a Last Key signs, its 67 chain cells light one after another (about 28ms each).
- Lane cells fill when a payment lands.
- New journal lines slide in.
- The mode light pulses once when the mode changes.
- Counters roll when a number changes.
- Ease is `cubic-bezier(.2,.7,.2,1)`, over 300 to 800ms.
- Everything respects `prefers-reduced-motion`.

### Pictures
- Product visuals first: the key sheet, the chain strip and the lanes.
- An illustration or photo appears only where it explains something, never as decoration.

### Copy rules
- Use short sentences. Name the object ("the Playbook pays the school"), not the technology.
- Say "Drill" wherever something is simulated, and say what the real trigger would be.
- Never write "quantum-proof". Say "post-quantum signatures, with a hash-based fallback".
- Every figure on a judge page is read from Diana or from a saved run, with its transaction link.
- Every screen has an empty, a loading and an error state, each with one plain sentence and one action.
