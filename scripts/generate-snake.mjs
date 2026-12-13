// Builds the animated contribution snake SVG from live GitHub data.
// The snake eats days from the fewest commits to the most.
// Env: GITHUB_TOKEN (required), GITHUB_USER, OUTPUT
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

const EMPTY = "#17233A";
const COLORS = {
  FIRST_QUARTILE: "#166534",
  SECOND_QUARTILE: "#16A34A",
  THIRD_QUARTILE: "#22C55E",
  FOURTH_QUARTILE: "#86EFAC",
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Grid geometry
const WEEKS = 53;
const ROWS = 7;
const X0 = 82;
const Y0 = 140;
const PITCH = 21;
const SIZE = 17;
const CORNER = 8; // turn radius

// Snake timing and shape (tail is last)
const SPEED = 260; // px per second
const MIN_DUR = 45;
const MAX_DUR = 150;
const TRAVEL = 0.94;
const SPACING = 4.4; // px between body segments
const RADII = [
  7.4, 7.36, 7.31, 7.24, 7.16, 7.08, 6.99, 6.89, 6.79, 6.68,
  6.58, 6.46, 6.34, 6.22, 6.1, 5.97, 5.84, 5.71, 5.58, 5.44,
  5.3, 5.15, 5.01, 4.86, 4.71, 4.56, 4.4, 4.25, 4.09, 3.93,
  3.76, 3.6, 3.43, 3.27, 3.1, 2.92, 2.75, 2.58, 2.4, 2.22,
];

// Directions: east, south, west, north
const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];

const fmt = (n) => n.toLocaleString("en-US");
const round = (n, d = 3) => Number(n.toFixed(d));
const cx = (col) => X0 + SIZE / 2 + col * PITCH;
const cy = (row) => Y0 + SIZE / 2 + row * PITCH;

export async function fetchCalendar(login, token) {
  const query = `query($login: String!) {
    user(login: $login) {
      contributionsCollection {
        contributionCalendar {
          totalContributions
          weeks { contributionDays { date weekday contributionCount contributionLevel } }
        }
      }
    }
  }`;
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "contribution-snake",
    },
    body: JSON.stringify({ query, variables: { login } }),
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
  const json = await res.json();
  if (json.errors) throw new Error(JSON.stringify(json.errors));
  if (!json.data?.user) throw new Error(`User not found: ${login}`);
  return json.data.user.contributionsCollection.contributionCalendar;
}

function stats(days) {
  let active = 0;
  let streak = 0;
  let best = 0;
  let busiest = 0;
  for (const { contributionCount: c } of days) {
    if (c > 0) {
      active++;
      streak++;
    } else {
      streak = 0;
    }
    best = Math.max(best, streak);
    busiest = Math.max(busiest, c);
  }
  return { active, best, busiest };
}

// Cheapest route from a state to the first state matching isGoal. A state is
// (cell, heading). The snake never reverses, and avoids days above the current tier.
function search(start, remaining, tier, isGoal) {
  const dist = new Array(WEEKS * ROWS * 4).fill(Infinity);
  const prev = new Array(dist.length);
  const buckets = [[start]];
  dist[start] = 0;

  for (let cost = 0; cost < buckets.length; cost++) {
    for (const state of buckets[cost] ?? []) {
      if (dist[state] !== cost) continue;
      const cell = Math.floor(state / 4);
      const dir = state % 4;
      if (isGoal(cell, dir)) {
        const path = [];
        for (let s = state; s !== start; s = prev[s]) path.push(s);
        return path.reverse();
      }
      const col = Math.floor(cell / ROWS);
      const row = cell % ROWS;
      DIRS.forEach(([dc, dr], next) => {
        if (next === (dir + 2) % 4) return;
        const c = col + dc;
        const r = row + dr;
        if (c < 0 || c >= WEEKS || r < 0 || r >= ROWS) return;
        const target = c * ROWS + r;
        const total = cost + 10 + (remaining[target] > tier ? 25 : 0) + (next !== dir ? 2 : 0);
        const s = target * 4 + next;
        if (total < dist[s]) {
          dist[s] = total;
          prev[s] = state;
          (buckets[total] ??= []).push(s);
        }
      });
    }
  }
  throw new Error("No route found");
}

// Decide where the snake goes and when each day gets eaten
export function plan(weeks) {
  const remaining = new Array(WEEKS * ROWS).fill(0);
  weeks.forEach((week, col) => {
    for (const day of week.contributionDays) remaining[col * ROWS + day.weekday] = day.contributionCount;
  });
  const tiers = [...new Set(remaining.filter((n) => n > 0))].sort((a, b) => a - b);

  const first = tiers.length ? remaining.indexOf(tiers[0]) : 3;
  let state = (first % ROWS) * 4; // column 0, heading east
  const cells = [first % ROWS];
  const eaten = [];

  const visit = (tier) => {
    const cell = cells[cells.length - 1];
    if (remaining[cell] !== tier) return;
    eaten.push({ cell, step: cells.length - 1, count: tier });
    remaining[cell] = 0;
  };
  const move = (path, tier) => {
    for (const s of path) {
      state = s;
      cells.push(Math.floor(s / 4));
      visit(tier);
    }
  };

  for (const tier of tiers) {
    visit(tier);
    while (remaining.includes(tier)) {
      move(search(state, remaining, tier, (cell) => remaining[cell] === tier), tier);
    }
  }
  // Leave through the right edge
  move(search(state, remaining, Infinity, (cell, dir) => cell >= (WEEKS - 1) * ROWS && dir !== 2), -1);

  return { cells, eaten };
}

// Turn the visited cells into a smooth SVG path, tracking the distance to each cell
function buildRoute(cells) {
  const centers = cells.map((cell) => ({ x: cx(Math.floor(cell / ROWS)), y: cy(cell % ROWS) }));
  const points = [
    { x: -70, y: centers[0].y },
    ...centers,
    { x: 1420, y: centers[centers.length - 1].y },
  ];
  const unit = (a, b) => ({ x: Math.sign(b.x - a.x), y: Math.sign(b.y - a.y) });
  const gap = (a, b) => Math.abs(b.x - a.x) + Math.abs(b.y - a.y);

  let d = `M${points[0].x} ${points[0].y}`;
  let pos = points[0];
  let length = 0;
  const at = [];

  for (let i = 1; i < points.length - 1; i++) {
    const v = points[i];
    const into = unit(points[i - 1], v);
    const out = unit(v, points[i + 1]);
    if (into.x === out.x && into.y === out.y) {
      length += gap(pos, v);
      at.push(length);
      pos = v;
      continue;
    }
    const a = { x: v.x - into.x * CORNER, y: v.y - into.y * CORNER };
    const b = { x: v.x + out.x * CORNER, y: v.y + out.y * CORNER };
    const sweep = into.x * out.y - into.y * out.x > 0 ? 1 : 0;
    length += gap(pos, a);
    at.push(length + (Math.PI * CORNER) / 4);
    length += (Math.PI * CORNER) / 2;
    d += ` L${a.x} ${a.y} A${CORNER} ${CORNER} 0 0 ${sweep} ${b.x} ${b.y}`;
    pos = b;
  }
  const end = points[points.length - 1];
  length += gap(pos, end);
  d += ` L${end.x} ${end.y}`;

  return { d, length, at };
}

// 5x7 pixel digits for the stats, so they look like the contribution grid
// and need no web font
const GLYPHS = {
  0: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  1: ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  2: ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  3: ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  4: ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  5: ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  6: ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  7: ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  8: ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  9: ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  ",": ["00", "00", "00", "00", "00", "01", "01", "10"],
};

// Right-aligned at x = right, with the digits sitting on y = 58
function pixelNumber(right, value) {
  const px = 3.2;
  const chars = [...fmt(value)];
  const width = chars.reduce((sum, ch) => sum + (GLYPHS[ch][0].length + 1) * px, -px);
  let x = right - width;
  let rects = "";
  for (const ch of chars) {
    GLYPHS[ch].forEach((line, row) => {
      [...line].forEach((bit, col) => {
        if (bit === "1") rects += `<rect x="${round(x + col * px, 1)}" y="${round(58 - 7 * px + row * px, 1)}" width="2.9" height="2.9" rx=".7"/>`;
      });
    });
    x += (GLYPHS[ch][0].length + 1) * px;
  }
  return `<g fill="#E0F2FE">${rects}</g>`;
}

function monthLabels(weeks) {
  const labels = [];
  let previous = -1;
  weeks.forEach((week, col) => {
    const month = Number(week.contributionDays[0].date.slice(5, 7)) - 1;
    if (month !== previous) labels.push({ month, col });
    previous = month;
  });
  // Drop a partial first month that would overlap the next label
  if (labels.length > 1 && labels[1].col - labels[0].col < 3) labels.shift();
  return labels
    .filter(({ col }) => col < WEEKS - 2) // no room for a label at the right edge
    .map(({ month, col }) => `<text x="${X0 - 2 + col * PITCH}" y="126" class="mut">${MONTHS[month]}</text>`)
    .join("\n");
}

export function renderSvg(calendar, login) {
  const weeks = calendar.weeks.slice(-WEEKS);
  const days = weeks.flatMap((w) => w.contributionDays);
  const total = calendar.totalContributions;
  const dailyTotal = days.reduce((sum, day) => sum + day.contributionCount, 0);
  if (!Number.isInteger(total) || total < 0) {
    throw new Error(`Invalid GitHub calendar total: ${total}`);
  }
  if (dailyTotal !== total) {
    throw new Error(`Contribution data mismatch: calendar total is ${total}, daily total is ${dailyTotal}`);
  }
  const { active, best, busiest } = stats(days);

  const { cells, eaten } = plan(weeks);
  const { d, length, at } = buildRoute(cells);
  const dur = Math.min(MAX_DUR, Math.max(MIN_DUR, Math.ceil(length / (SPEED * TRAVEL))));
  const speed = length / (dur * TRAVEL);
  const eatTime = new Map(eaten.map((e) => [e.cell, round((TRAVEL * at[e.step]) / length, 5)]));

  let empty = "";
  let filled = "";
  weeks.forEach((week, col) => {
    for (const day of week.contributionDays) {
      const rect = `<rect x="${X0 + col * PITCH}" y="${Y0 + day.weekday * PITCH}" width="${SIZE}" height="${SIZE}" rx="4"`;
      empty += `${rect} fill="${EMPTY}"/>`;
      const color = COLORS[day.contributionLevel];
      if (!color) continue;
      const t = eatTime.get(col * ROWS + day.weekday);
      filled += `${rect} fill="${color}"><animate attributeName="opacity" dur="${dur}s" repeatCount="indefinite" calcMode="discrete" keyTimes="0;${t}" values="1;0"/></rect>`;
    }
  });

  const motion = (extra) =>
    `<animateMotion dur="${dur}s" ${extra}repeatCount="indefinite" calcMode="linear" keyPoints="0;1;1" keyTimes="0;${TRAVEL};1"><mpath href="#route"/></animateMotion>`;

  const body = RADII.map((r, i) => {
    const begin = round(((i + 1) * SPACING) / speed);
    const fill = Math.floor(i / 3) % 2 ? "bB" : "bA";
    return `<circle r="${r}" fill="url(#${fill})" visibility="hidden" filter="url(#sh)"><set attributeName="visibility" to="visible" begin="${begin}s" fill="freeze"/>${motion(`begin="${begin}s" `)}</circle>`;
  })
    .reverse()
    .join("\n");

  const stat = (x, value, label) =>
    `${pixelNumber(x, value)}<text x="${x}" y="76" text-anchor="end" class="lab">${label}</text>`;

  const legend = [EMPTY, ...Object.values(COLORS)]
    .map((c, i) => `<rect x="${1063 + i * 21}" y="322" width="14" height="14" rx="3.5" fill="${c}"/>`)
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 360" width="1280" height="360" role="img" aria-labelledby="ts ds">
<title id="ts">${login} contribution snake</title>
<desc id="ds">A snake eats the last year of GitHub contributions for ${login}, from the quietest days to the busiest. ${fmt(total)} contributions on ${fmt(active)} active days.</desc>
<style>text{font-family:system-ui,-apple-system,"Segoe UI",sans-serif}.mut{fill:#8FA3C2;font-size:12px}.lab{font-size:12px;fill:#8FA3C2}</style>
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#071321"/><stop offset="1" stop-color="#101B35"/></linearGradient>
<pattern id="gr" width="32" height="32" patternUnits="userSpaceOnUse"><path d="M32 0H0V32" fill="none" stroke="#93C5FD" stroke-opacity=".06"/></pattern>
<clipPath id="cl"><rect width="1280" height="360" rx="24"/></clipPath>
<radialGradient id="bA" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#EDE9FE"/><stop offset=".45" stop-color="#8B5CF6"/><stop offset="1" stop-color="#4C1D95"/></radialGradient>
<radialGradient id="bB" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#E0E7FF"/><stop offset=".45" stop-color="#6366F1"/><stop offset="1" stop-color="#312E81"/></radialGradient>
<radialGradient id="hd" cx=".4" cy=".3" r=".85"><stop offset="0" stop-color="#F5F3FF"/><stop offset=".4" stop-color="#A78BFA"/><stop offset="1" stop-color="#5B21B6"/></radialGradient>
<filter id="sh" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="1.5" stdDeviation="2" flood-color="#000" flood-opacity=".45"/></filter>
<path id="route" d="${d}"/>
</defs>
<g clip-path="url(#cl)">
<rect width="1280" height="360" fill="url(#bg)"/><rect width="1280" height="360" fill="url(#gr)"/>
<text x="42" y="52" fill="#7DD3FC" font-size="22" font-weight="800">Contributions</text>
${stat(788, total, "contributions")}
${stat(938, active, "active days")}
${stat(1088, best, "day best streak")}
${stat(1238, busiest, "busiest day")}
${monthLabels(weeks)}
<text x="68" y="173.5" text-anchor="end" class="mut">Mon</text>
<text x="68" y="215.5" text-anchor="end" class="mut">Wed</text>
<text x="68" y="257.5" text-anchor="end" class="mut">Fri</text>
<g>${empty}</g>
<g><animate attributeName="opacity" dur="${dur}s" repeatCount="indefinite" calcMode="linear" keyTimes="0;0.02;1" values="0;1;1"/>${filled}</g>
${body}
<g filter="url(#sh)">${motion("rotate=\"auto\" ")}<ellipse rx="10.5" ry="8" fill="url(#hd)"/><circle cx="3.6" cy="-4.3" r="2.5" fill="#FEF9C3"/><circle cx="3.6" cy="4.3" r="2.5" fill="#FEF9C3"/><ellipse cx="4.1" cy="-4.3" rx=".8" ry="1.9" fill="#1E1B4B"/><ellipse cx="4.1" cy="4.3" rx=".8" ry="1.9" fill="#1E1B4B"/><g stroke="#FB7185" stroke-width="1.5" stroke-linecap="round" fill="none"><path d="M10 0H17M17 0L21 -3M17 0L21 3"><animate attributeName="opacity" dur="2.4s" repeatCount="indefinite" keyTimes="0;.12;.3;.42;1" values="0;1;1;0;0"/></path></g></g>
<text x="1055" y="334" text-anchor="end" class="mut">Less</text>
${legend}
<text x="1172" y="334" class="mut">More</text>
</g>
<rect x=".5" y=".5" width="1279" height="359" rx="23.5" fill="none" stroke="#93C5FD" stroke-opacity=".25"/>
</svg>
`;
}

async function main() {
  const login = process.env.GITHUB_USER || "VishalHilal";
  const output = process.env.OUTPUT || "dist/contribution-snake.svg";
  const previewOutput = process.env.PREVIEW_OUTPUT || "assets/contribution-snake-preview.svg";
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error("GITHUB_TOKEN is not set");

  const calendar = await fetchCalendar(login, token);
  const svg = renderSvg(calendar, login);
  await mkdir(dirname(output), { recursive: true });
  await mkdir(dirname(previewOutput), { recursive: true });
  await writeFile(output, svg);
  await writeFile(previewOutput, svg);

  const days = calendar.weeks.flatMap((week) => week.contributionDays);
  const { active, best, busiest } = stats(days);
  const summary = [
    "### Contribution snake data",
    `- Total contributions: **${calendar.totalContributions.toLocaleString("en-US")}**`,
    `- Active days: **${active.toLocaleString("en-US")}**`,
    `- Best streak: **${best.toLocaleString("en-US")} days**`,
    `- Busiest day: **${busiest.toLocaleString("en-US")} contributions**`,
    `- Generated: ${new Date().toISOString()}`,
    "",
  ].join("\\n");
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
  }

  console.log(`Wrote ${output} and ${previewOutput}: ${calendar.totalContributions.toLocaleString("en-US")} contributions; ${active} active days; best streak ${best}; busiest day ${busiest}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
