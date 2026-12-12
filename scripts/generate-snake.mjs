// Builds the animated contribution snake SVG from live GitHub data.
// Env: GITHUB_TOKEN (required), GITHUB_USER, OUTPUT
import { mkdir, writeFile } from "node:fs/promises";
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
const X0 = 82;
const Y0 = 140;
const PITCH = 21;
const SIZE = 17;

// Snake timing and shape (tail is last)
const DUR = 60;
const TRAVEL = 0.94;
const SPACING = 4.4; // px between body segments
const RADII = [
  7.4, 7.36, 7.31, 7.24, 7.16, 7.08, 6.99, 6.89, 6.79, 6.68,
  6.58, 6.46, 6.34, 6.22, 6.1, 5.97, 5.84, 5.71, 5.58, 5.44,
  5.3, 5.15, 5.01, 4.86, 4.71, 4.56, 4.4, 4.25, 4.09, 3.93,
  3.76, 3.6, 3.43, 3.27, 3.1, 2.92, 2.75, 2.58, 2.4, 2.22,
];

const fmt = (n) => n.toLocaleString("en-US");
const round = (n, d = 3) => Number(n.toFixed(d));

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

// Serpentine route: down even columns, up odd columns
function route() {
  const top = Y0 + SIZE / 2;
  const bottom = top + 6 * PITCH;
  const cx = (col) => X0 + SIZE / 2 + col * PITCH;
  const half = PITCH / 2;

  let d = `M-70 ${top} H${cx(0) - 3} A3 3 0 0 1 ${cx(0)} ${top + 3} V${bottom}`;
  for (let col = 1; col < WEEKS; col++) {
    const down = col % 2 === 0;
    const turnY = down ? top : bottom;
    d += ` A${half} ${half} 0 0 ${down ? 1 : 0} ${cx(col)} ${turnY} V${down ? bottom : top}`;
  }
  d += ` A${half} ${half} 0 0 0 ${cx(WEEKS - 1) + half} ${bottom + half} H1350`;

  // Path length, used to space the body segments evenly
  const length =
    cx(0) - 3 + 70 +
    (Math.PI * 3) / 2 +
    (bottom - top - 3) +
    (WEEKS - 1) * (Math.PI * half + (bottom - top)) +
    (Math.PI * half) / 2 +
    (1350 - cx(WEEKS - 1) - half);

  return { d, length };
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

export function renderSvg(calendar, login, generatedOn) {
  const weeks = calendar.weeks.slice(-WEEKS);
  const days = weeks.flatMap((w) => w.contributionDays);
  const total = calendar.totalContributions;
  const { active, best, busiest } = stats(days);
  const { d, length } = route();
  const speed = length / (DUR * TRAVEL);

  let empty = "";
  let filled = "";
  weeks.forEach((week, col) => {
    for (const day of week.contributionDays) {
      const rect = `<rect x="${X0 + col * PITCH}" y="${Y0 + day.weekday * PITCH}" width="${SIZE}" height="${SIZE}" rx="4"`;
      empty += `${rect} fill="${EMPTY}"/>`;
      const color = COLORS[day.contributionLevel];
      if (color) filled += `${rect} fill="${color}"/>`;
    }
  });

  const motion = (extra) =>
    `<animateMotion dur="${DUR}s" ${extra}repeatCount="indefinite" calcMode="linear" keyPoints="0;1;1" keyTimes="0;${TRAVEL};1"><mpath href="#route"/></animateMotion>`;

  const body = RADII.map((r, i) => {
    const begin = round(((i + 1) * SPACING) / speed);
    const fill = Math.floor(i / 3) % 2 ? "bB" : "bA";
    return `<circle r="${r}" fill="url(#${fill})" visibility="hidden" filter="url(#sh)"><set attributeName="visibility" to="visible" begin="${begin}s" fill="freeze"/>${motion(`begin="${begin}s" `)}</circle>`;
  })
    .reverse()
    .join("\n");

  const stat = (x, value, label) =>
    `<text x="${x}" y="58" text-anchor="end" class="big">${fmt(value)}</text><text x="${x}" y="76" text-anchor="end" class="lab">${label}</text>`;

  const legend = [EMPTY, ...Object.values(COLORS)]
    .map((c, i) => `<rect x="${1063 + i * 21}" y="322" width="14" height="14" rx="3.5" fill="${c}"/>`)
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 360" width="1280" height="360" role="img" aria-labelledby="ts ds">
<title id="ts">${login} contribution snake</title>
<desc id="ds">A snake slithers through the last year of GitHub contributions for ${login}, eating every green day. ${fmt(total)} contributions on ${fmt(active)} active days.</desc>
<style>text{font-family:system-ui,-apple-system,"Segoe UI",sans-serif}.mut{fill:#8FA3C2;font-size:12px}.big{font-size:26px;font-weight:800;fill:#E0F2FE}.lab{font-size:12px;fill:#8FA3C2}</style>
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#071321"/><stop offset="1" stop-color="#101B35"/></linearGradient>
<pattern id="gr" width="32" height="32" patternUnits="userSpaceOnUse"><path d="M32 0H0V32" fill="none" stroke="#93C5FD" stroke-opacity=".06"/></pattern>
<clipPath id="cl"><rect width="1280" height="360" rx="24"/></clipPath>
<radialGradient id="bA" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#EDE9FE"/><stop offset=".45" stop-color="#8B5CF6"/><stop offset="1" stop-color="#4C1D95"/></radialGradient>
<radialGradient id="bB" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#E0E7FF"/><stop offset=".45" stop-color="#6366F1"/><stop offset="1" stop-color="#312E81"/></radialGradient>
<radialGradient id="hd" cx=".4" cy=".3" r=".85"><stop offset="0" stop-color="#F5F3FF"/><stop offset=".4" stop-color="#A78BFA"/><stop offset="1" stop-color="#5B21B6"/></radialGradient>
<filter id="sh" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="1.5" stdDeviation="2" flood-color="#000" flood-opacity=".45"/></filter>
<mask id="eat" maskUnits="userSpaceOnUse" x="0" y="0" width="1280" height="360"><rect width="1280" height="360" fill="#fff"/><path d="${d}" fill="none" stroke="#000" stroke-width="24" pathLength="1000" stroke-dasharray="1000 1000" stroke-dashoffset="1000"><animate attributeName="stroke-dashoffset" dur="${DUR}s" repeatCount="indefinite" calcMode="linear" keyTimes="0;${TRAVEL};1" values="1000;0;0"/></path></mask>
<path id="route" d="${d}"/>
</defs>
<g clip-path="url(#cl)">
<rect width="1280" height="360" fill="url(#bg)"/><rect width="1280" height="360" fill="url(#gr)"/>
<text x="42" y="52" fill="#7DD3FC" font-size="22" font-weight="800">Contributions</text>
<text x="42" y="76" class="mut" style="font-size:14px;fill:#A5B4FC">Every green day in the last year, one snake · updates automatically</text>
${stat(788, total, "contributions")}
${stat(938, active, "active days")}
${stat(1088, best, "day best streak")}
${stat(1238, busiest, "busiest day")}
${monthLabels(weeks)}
<text x="68" y="173.5" text-anchor="end" class="mut">Mon</text>
<text x="68" y="215.5" text-anchor="end" class="mut">Wed</text>
<text x="68" y="257.5" text-anchor="end" class="mut">Fri</text>
<g>${empty}</g>
<g mask="url(#eat)"><animate attributeName="opacity" dur="${DUR}s" repeatCount="indefinite" calcMode="linear" keyTimes="0;0.05;1" values="0;1;1"/>${filled}</g>
${body}
<g filter="url(#sh)">${motion("rotate=\"auto\" ")}<ellipse rx="10.5" ry="8" fill="url(#hd)"/><circle cx="3.6" cy="-4.3" r="2.5" fill="#FEF9C3"/><circle cx="3.6" cy="4.3" r="2.5" fill="#FEF9C3"/><ellipse cx="4.1" cy="-4.3" rx=".8" ry="1.9" fill="#1E1B4B"/><ellipse cx="4.1" cy="4.3" rx=".8" ry="1.9" fill="#1E1B4B"/><g stroke="#FB7185" stroke-width="1.5" stroke-linecap="round" fill="none"><path d="M10 0H17M17 0L21 -3M17 0L21 3"><animate attributeName="opacity" dur="2.4s" repeatCount="indefinite" keyTimes="0;.12;.3;.42;1" values="0;1;1;0;0"/></path></g></g>
<text x="1055" y="334" text-anchor="end" class="mut">Less</text>
${legend}
<text x="1172" y="334" class="mut">More</text>
<text x="42" y="334" class="mut">@${login} · generated ${generatedOn} from live GitHub data</text>
</g>
<rect x=".5" y=".5" width="1279" height="359" rx="23.5" fill="none" stroke="#93C5FD" stroke-opacity=".25"/>
</svg>
`;
}

async function main() {
  const login = process.env.GITHUB_USER || "VishalHilal";
  const output = process.env.OUTPUT || "dist/contribution-snake.svg";
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error("GITHUB_TOKEN is not set");

  const calendar = await fetchCalendar(login, token);
  const svg = renderSvg(calendar, login, new Date().toISOString().slice(0, 10));
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, svg);
  console.log(`Wrote ${output}: ${calendar.totalContributions} contributions`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
