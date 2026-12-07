// Standalone HTML page shown in the system browser after Google OAuth redirects back to localhost.
// Matches Bedrock's "Frost and slate" design system (light & dark), Onest + JetBrains Mono typography,
// and tasteskill motion choreography (word-masked h1 entrance, --m-ease-enter settling, quiet hover/press).

import type { Profile } from './google.ts'

export type AuthPageOptions = {
  ok: boolean
  profile?: Partial<Profile>
  error?: string
  lang?: 'ru' | 'en'
  theme?: 'light' | 'dark' | 'auto'
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

// Bedrock's layered strata mark as an inline SVG favicon so the browser tab matches the desktop app.
const FAVICON =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
      '<rect width="32" height="32" rx="8" fill="#0d7480"/>' +
      '<path d="M0 22h32v2a8 8 0 0 1-8 8H8a8 8 0 0 1-8-8v-2Z" fill="#07444c"/>' +
      '</svg>',
  )

type Copy = {
  titleOk: string
  titleErr: string
  statusOk: string
  statusErr: string
  headingOk: string
  headingErr: string
  subtitleOk: string
  subtitleErr: string
  accountTag: string
  closeBtn: string
  closeFallback: (kbd: string) => string
  retryHint: string
  footerLeft: string
  footerClose: string
  reasons: Record<string, string>
}

const COPY: Record<'ru' | 'en', Copy> = {
  ru: {
    titleOk: 'Вход выполнен — Bedrock',
    titleErr: 'Вход не выполнен — Bedrock',
    statusOk: 'Сессия активна',
    statusErr: 'Вход отменён',
    headingOk: 'Вход выполнен',
    headingErr: 'Вход не выполнен',
    subtitleOk: 'Аккаунт подключён. Окно Bedrock сейчас откроется — можно продолжить работу с заметками.',
    subtitleErr: 'Авторизация была отменена или завершилась с ошибкой. Вернитесь в Bedrock и попробуйте ещё раз.',
    accountTag: 'Google',
    closeBtn: 'Закрыть вкладку',
    closeFallback: (kbd) => `Эту вкладку можно закрыть вручную (${kbd}) и вернуться в Bedrock.`,
    retryHint: 'Переключитесь в окно Bedrock, чтобы повторить попытку.',
    footerLeft: 'Локальный вход · PKCE',
    footerClose: 'закрыть вкладку',
    reasons: {
      access_denied: 'Доступ отклонён пользователем',
      invalid_grant: 'Код авторизации устарел — попробуйте войти заново',
      temporarily_unavailable: 'Сервис Google временно недоступен',
    },
  },
  en: {
    titleOk: 'Signed in — Bedrock',
    titleErr: 'Sign-in failed — Bedrock',
    statusOk: 'Session active',
    statusErr: 'Sign-in cancelled',
    headingOk: 'You are signed in',
    headingErr: 'Sign-in was not completed',
    subtitleOk: 'Your account is connected. Bedrock is ready — you can return to your notes.',
    subtitleErr: 'Authorization was cancelled or failed. Return to Bedrock and try again.',
    accountTag: 'Google',
    closeBtn: 'Close this tab',
    closeFallback: (kbd) => `You can safely close this tab (${kbd}) and return to Bedrock.`,
    retryHint: 'Switch back to the Bedrock window to try again.',
    footerLeft: 'Local loopback · PKCE',
    footerClose: 'close tab',
    reasons: {
      access_denied: 'Access was denied',
      invalid_grant: 'Authorization code expired — please sign in again',
      temporarily_unavailable: 'Google authentication is temporarily unavailable',
    },
  },
}

const CSS = `:root {
  color-scheme: light;
  --font: 'Onest', 'Segoe UI', system-ui, -apple-system, sans-serif;
  --mono: 'JetBrains Mono', Consolas, ui-monospace, monospace;
  --r-sm: 8px;
  --r-md: 12px;
  --r-lg: 20px;

  /* tasteskill motion tokens: zero bounce, zero overshoot */
  --m-in: 150ms;
  --m-out: 120ms;
  --m-press: 90ms;
  --m-ease: cubic-bezier(0.2, 0.8, 0.2, 1);
  --m-ease-enter: cubic-bezier(0.22, 1, 0.36, 1);

  /* Frost and slate (light) */
  --bg: #f7f9fa;
  --bg-side: #eef2f4;
  --bg-soft: #e3e9ec;
  --surface: #ffffff;
  --text: #1f3038;
  --muted: #5d6b72;
  --faint: #8a979d;
  --border: #d9e1e5;
  --border-strong: #c3ced3;
  --accent: #0d7480;
  --accent-ink: #ffffff;
  --accent-soft: #dbeef0;
  --accent-text: #0b6670;
  --ok: #2f9e6e;
  --danger: #c43245;
  --danger-text: #b8293b;
  --danger-soft: color-mix(in srgb, var(--danger) 11%, var(--surface));
  --danger-border: color-mix(in srgb, var(--danger) 28%, var(--border));
  --graph-node: #7d8b92;
  --graph-line: #cad3d7;
  --shadow-lg: 0 2px 6px rgb(31 48 56 / 0.08), 0 24px 60px rgb(31 48 56 / 0.16);
}

:root[data-theme='dark'] {
  color-scheme: dark;
  --bg: #131d22;
  --bg-side: #18242a;
  --bg-soft: #22323a;
  --surface: #1c2a31;
  --text: #e6edf0;
  --muted: #9ea9ae;
  --faint: #75838a;
  --border: #2a3a42;
  --border-strong: #384a53;
  --accent: #4cc2cd;
  --accent-ink: #0d1a1e;
  --accent-soft: #173c42;
  --accent-text: #6fd2db;
  --ok: #4cc28c;
  --danger: #c93448;
  --danger-text: #ef7484;
  --danger-soft: color-mix(in srgb, var(--danger) 18%, var(--surface));
  --danger-border: color-mix(in srgb, var(--danger) 38%, var(--border));
  --graph-node: #93a2a9;
  --graph-line: #3a4b53;
  --shadow-lg: 0 2px 6px rgb(0 0 0 / 0.35), 0 24px 60px rgb(0 0 0 / 0.45);
}

@media (prefers-color-scheme: dark) {
  :root[data-theme='auto'] {
    color-scheme: dark;
    --bg: #131d22;
    --bg-side: #18242a;
    --bg-soft: #22323a;
    --surface: #1c2a31;
    --text: #e6edf0;
    --muted: #9ea9ae;
    --faint: #75838a;
    --border: #2a3a42;
    --border-strong: #384a53;
    --accent: #4cc2cd;
    --accent-ink: #0d1a1e;
    --accent-soft: #173c42;
    --accent-text: #6fd2db;
    --ok: #4cc28c;
    --danger: #c93448;
    --danger-text: #ef7484;
    --danger-soft: color-mix(in srgb, var(--danger) 18%, var(--surface));
    --danger-border: color-mix(in srgb, var(--danger) 38%, var(--border));
    --graph-node: #93a2a9;
    --graph-line: #3a4b53;
    --shadow-lg: 0 2px 6px rgb(0 0 0 / 0.35), 0 24px 60px rgb(0 0 0 / 0.45);
  }
}

* { box-sizing: border-box; }

html, body {
  margin: 0;
  min-height: 100%;
  background: var(--bg);
  color: var(--text);
  font: 14px/1.5 var(--font);
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

::selection { background: var(--accent-soft); }

.stage {
  position: relative;
  min-height: 100dvh;
  display: grid;
  place-items: center;
  padding: 24px;
  overflow: hidden;
  isolation: isolate;
}
.stage.is-ok { --tone: var(--accent); }
.stage.is-err { --tone: var(--danger); }

/* Canvas dot-grid backdrop, softly feathered around the viewport center */
.bg-grid {
  position: fixed;
  inset: 0;
  z-index: -3;
  background-image: radial-gradient(circle, color-mix(in srgb, var(--border-strong) 72%, transparent) 1px, transparent 1px);
  background-size: 24px 24px;
  -webkit-mask-image: radial-gradient(ellipse 68% 68% at 50% 50%, #000 32%, transparent 100%);
  mask-image: radial-gradient(ellipse 68% 68% at 50% 50%, #000 32%, transparent 100%);
  opacity: 0.7;
  pointer-events: none;
}

/* Soft frost ambient glow behind the card */
.bg-aura {
  position: fixed;
  z-index: -2;
  width: min(760px, 110vw);
  height: min(560px, 90vh);
  border-radius: 50%;
  background: radial-gradient(
    ellipse at 50% 45%,
    color-mix(in srgb, var(--tone) 15%, transparent) 0%,
    color-mix(in srgb, var(--tone) 5%, transparent) 46%,
    transparent 74%
  );
  filter: blur(18px);
  pointer-events: none;
}

/* Knowledge Graph constellations framing the sides (draw once during entrance, then rest cleanly) */
.bg-graph {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: -1;
  opacity: 0.42;
  pointer-events: none;
}
.bg-graph line {
  stroke: var(--graph-line);
  stroke-width: 1.25;
  stroke-dasharray: 100;
  stroke-dashoffset: 0;
}
.bg-graph .g-node { fill: var(--graph-node); }
.bg-graph .g-accent { fill: var(--tone); }

/* Card: mirrors Bedrock's frameless window (.titlebar + .setup + .status) */
.card {
  position: relative;
  width: min(456px, 100%);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  box-shadow: var(--shadow-lg);
  overflow: hidden;
}

.card-bar {
  position: relative;
  height: 40px;
  padding: 0 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  background: var(--bg-side);
  border-bottom: 1px solid var(--border);
  user-select: none;
}

/* Active-pane accent hairline sweeping cleanly along the titlebar border */
.card-accent-line {
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 2px;
  background: linear-gradient(90deg, transparent 0%, var(--tone) 22%, var(--tone) 78%, transparent 100%);
  transform-origin: left center;
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
  font-size: 13.5px;
  letter-spacing: -0.015em;
  color: var(--text);
}

.brand-mark {
  width: 15px;
  height: 15px;
  border-radius: 4px;
  background: var(--accent);
  box-shadow: inset 0 -4px 0 color-mix(in srgb, var(--accent) 60%, black);
  flex: none;
}

.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  font-weight: 500;
  color: var(--muted);
}

/* Live dot (motion.md: 2.4s ring grows and fades while the dot stands still) */
.dot {
  position: relative;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
}
.dot.online {
  background: var(--ok);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 20%, transparent);
}
.dot.online::after {
  content: '';
  position: absolute;
  inset: -3px;
  border-radius: 50%;
  border: 1.5px solid var(--ok);
  opacity: 0;
  animation: dotRipple 2.4s var(--m-ease) 900ms infinite;
}
.dot.err {
  background: var(--danger);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--danger) 20%, transparent);
}

.card-body {
  padding: 34px 32px 28px;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
}

/* Hero status emblem */
.emblem {
  position: relative;
  width: 84px;
  height: 84px;
  display: grid;
  place-items: center;
  margin-bottom: 20px;
}

.emblem-ripple {
  position: absolute;
  inset: 8px;
  border-radius: 50%;
  border: 1.5px solid color-mix(in srgb, var(--tone) 42%, transparent);
  opacity: 0;
  pointer-events: none;
}

.emblem-core {
  position: relative;
  width: 68px;
  height: 68px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--accent-soft);
  border: 1px solid color-mix(in srgb, var(--accent) 26%, var(--border));
  box-shadow: 0 8px 24px color-mix(in srgb, var(--accent) 16%, transparent);
}
.is-err .emblem-core {
  background: var(--danger-soft);
  border-color: var(--danger-border);
  box-shadow: 0 8px 24px color-mix(in srgb, var(--danger) 14%, transparent);
}

.emblem-svg {
  width: 100%;
  height: 100%;
  display: block;
}
.emblem-ring {
  fill: none;
  stroke: var(--tone);
  stroke-width: 2.4;
  stroke-linecap: round;
  transform: rotate(-90deg);
  transform-origin: 34px 34px;
  stroke-dasharray: 100;
  stroke-dashoffset: 0;
}
.emblem-mark {
  fill: none;
  stroke: var(--tone);
  stroke-width: 3.4;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-dasharray: 100;
  stroke-dashoffset: 0;
}

h1 {
  margin: 0 0 8px;
  font-size: 24px;
  font-weight: 600;
  line-height: 1.24;
  letter-spacing: -0.025em;
  color: var(--text);
}

/* Word-mask spans used strictly during the entrance, then cleanly unwrapped */
.m-w {
  display: inline-block;
  overflow: clip;
  vertical-align: top;
  padding-bottom: 0.14em;
  margin-bottom: -0.14em;
}
.m-w__in { display: inline-block; }

.subtitle {
  margin: 0;
  max-width: 356px;
  font-size: 14px;
  line-height: 1.55;
  color: var(--muted);
}

/* Signed-in account card (non-linked -> stays still on hover) */
.account-card {
  width: 100%;
  margin-top: 22px;
  padding: 12px 14px;
  display: flex;
  align-items: center;
  gap: 12px;
  text-align: left;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
}

.avatar {
  width: 38px;
  height: 38px;
  border-radius: 50%;
  flex: none;
  display: grid;
  place-items: center;
  background: var(--accent);
  color: var(--accent-ink);
  font-weight: 600;
  font-size: 15px;
  letter-spacing: -0.01em;
}

.account-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.account-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.account-email {
  font-size: 12.5px;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.badge {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent-text);
  font-size: 11.5px;
  font-weight: 600;
}

.error-box {
  width: 100%;
  margin-top: 20px;
  padding: 10px 13px;
  display: flex;
  align-items: center;
  gap: 9px;
  text-align: left;
  border-radius: var(--r-sm);
  background: var(--danger-soft);
  border: 1px solid var(--danger-border);
  color: var(--danger-text);
  font: 500 13px/1.45 var(--font);
  overflow-wrap: anywhere;
}
.error-box svg { flex: none; }

/* Actions + tasteskill button hover/press layer */
.actions {
  width: 100%;
  margin-top: 22px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.btn {
  position: relative;
  width: 100%;
  height: 42px;
  padding: 0 16px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font: 500 14px/1 var(--font);
  border-radius: var(--r-sm);
  cursor: pointer;
  transition: background-color var(--m-out) var(--m-ease), color var(--m-out) var(--m-ease),
    border-color var(--m-out) var(--m-ease), transform var(--m-press) var(--m-ease);
}
.btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; transition-duration: 0s; }
.btn:active { transform: translateY(1px) scale(0.985); }

.btn-primary {
  background: var(--accent);
  color: var(--accent-ink);
  border: 1px solid var(--accent);
}
.btn-secondary {
  background: var(--surface);
  color: var(--text);
  border: 1px solid var(--border);
}

@media (hover: hover) and (pointer: fine) {
  .btn:hover {
    transform: translateY(-1px);
    transition-duration: var(--m-in), var(--m-in), var(--m-in), var(--m-press);
  }
  .btn-primary:hover {
    background: color-mix(in srgb, var(--accent) 86%, var(--text));
    border-color: transparent;
  }
  .btn-secondary:hover {
    background: var(--bg-soft);
    border-color: var(--border-strong);
  }
  .btn:active { transform: translateY(1px) scale(0.985); }
}

.hint {
  margin: 0;
  min-height: 18px;
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--muted);
  transition: opacity var(--m-in) var(--m-ease);
}
.hint[hidden] { display: none; }

/* Card footer strip */
.card-foot {
  padding: 11px 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  background: var(--bg-side);
  border-top: 1px solid var(--border);
  font-size: 12px;
  color: var(--muted);
}

.foot-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--faint);
}

.foot-shortcut {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

kbd {
  font: 11px/1.3 var(--mono);
  color: var(--muted);
  background: var(--bg);
  border: 1px solid var(--border);
  border-bottom-width: 2px;
  border-radius: 5px;
  padding: 1px 6px;
}

/* ---------- tasteskill page-open entrance (head guard + CSS settle + JS choreography) ---------- */
@media screen and (prefers-reduced-motion: no-preference) {
  /* Pre-paint hold while html.m-enter waits for fonts/script (never longer than the 700ms safety mark) */
  html.m-enter:not(.m-enter-done) .stage[data-enter]:not(.is-entering, .is-entered) .card {
    opacity: 0;
    transform: translateY(16px) scale(0.975);
  }
  html.m-enter:not(.m-enter-done) .stage[data-enter]:not(.is-entering, .is-entered) :is(.bg-grid, .bg-aura, .bg-graph) {
    opacity: 0;
  }
  html.m-enter:not(.m-enter-done) .stage[data-enter]:not(.is-entering, .is-entered) [data-enter-step],
  html.m-enter:not(.m-enter-done) .stage[data-enter]:not(.is-entering, .is-entered) h1 {
    opacity: 0;
  }
  html.m-enter:not(.m-enter-done) .stage[data-enter]:not(.is-entering, .is-entered) .card-accent-line {
    transform: scaleX(0);
  }
  html.m-enter:not(.m-enter-done) .stage[data-enter]:not(.is-entering, .is-entered) :is(.emblem-ring, .emblem-mark, .bg-graph line) {
    stroke-dashoffset: 100;
  }

  /* Safety fallback if script arrives after 700ms: smooth CSS fade-in */
  html.m-enter.m-enter-done .stage[data-enter]:not(.is-entering, .is-entered) :is(.card, .bg-grid, .bg-aura, .bg-graph, [data-enter-step], h1) {
    transition: opacity 420ms var(--m-ease), transform 600ms var(--m-ease-enter);
  }

  /* Active entrance transitions once .is-entering begins */
  .stage[data-enter].is-entering .bg-grid { animation: gridIn 680ms var(--m-ease-enter) both; }
  .stage[data-enter].is-entering .bg-aura { animation: auraIn 860ms var(--m-ease-enter) both; }
  .stage[data-enter].is-entering .bg-graph { animation: graphIn 720ms var(--m-ease-enter) 80ms both; }
  .stage[data-enter].is-entering .bg-graph line { animation: strokeDraw 880ms var(--m-ease-enter) 140ms both; }
  .stage[data-enter].is-entering .card { animation: cardSettle 700ms var(--m-ease-enter) 40ms both; }
  .stage[data-enter].is-entering .card-accent-line { animation: lineSweep 640ms var(--m-ease-enter) 180ms both; }
  .stage[data-enter].is-entering .emblem-core { animation: emblemSettle 560ms var(--m-ease-enter) 120ms both; }
  .stage[data-enter].is-entering .emblem-ring { animation: strokeDraw 580ms var(--m-ease-enter) 180ms both; }
  .stage[data-enter].is-entering .emblem-mark { animation: strokeDraw 380ms var(--m-ease-enter) 360ms both; }
  .stage[data-enter].is-entering .emblem-mark.second { animation-delay: 460ms; }
  .stage.is-ok[data-enter].is-entering .emblem-ripple { animation: rippleOut 840ms var(--m-ease-enter) 280ms both; }
}

@keyframes gridIn {
  from { opacity: 0; }
  to { opacity: 0.7; }
}
@keyframes auraIn {
  from { opacity: 0; transform: scale(0.92); }
  to { opacity: 1; transform: scale(1); }
}
@keyframes graphIn {
  from { opacity: 0; }
  to { opacity: 0.42; }
}
@keyframes cardSettle {
  from { opacity: 0; transform: translateY(16px) scale(0.975); }
  to { opacity: 1; transform: none; }
}
@keyframes lineSweep {
  from { transform: scaleX(0); opacity: 0.35; }
  to { transform: scaleX(1); opacity: 1; }
}
@keyframes emblemSettle {
  from { opacity: 0; transform: scale(0.92); }
  to { opacity: 1; transform: scale(1); }
}
@keyframes strokeDraw {
  from { stroke-dashoffset: 100; }
  to { stroke-dashoffset: 0; }
}
@keyframes rippleOut {
  0% { opacity: 0.48; transform: scale(0.9); }
  100% { opacity: 0; transform: scale(1.52); }
}
@keyframes dotRipple {
  0% { opacity: 0.6; transform: scale(0.9); }
  75%, 100% { opacity: 0; transform: scale(2.1); }
}

@media (max-width: 480px) {
  .stage { padding: 16px; }
  .card-body { padding: 26px 20px 22px; }
  .card-foot { flex-direction: column; align-items: center; gap: 6px; }
  .bg-graph { display: none; }
}

@media (prefers-reduced-motion: reduce) {
  /* Vestibular-safe reduced motion: zero spatial travel, zoom, or loops; keep a calm opacity reveal and press tone. */
  .btn:is(:hover, :active) { transform: none !important; transition-duration: 0ms !important; }
  .btn-primary:active { background: color-mix(in srgb, var(--accent) 76%, var(--text)); }
  .btn-secondary:active { background: var(--border); }
  .dot.online::after, .emblem-ripple { display: none; animation: none !important; }
  html.m-enter:not(.m-enter-done) .stage[data-enter]:not(.is-entering, .is-entered) :is(.card, [data-enter-step], h1) { opacity: 0; }
  .stage[data-enter].is-entering .card { animation: softFade 440ms var(--m-ease-enter) both; }
  .stage[data-enter].is-entering .emblem-ring { animation: strokeDraw 460ms var(--m-ease-enter) 90ms both; }
  .stage[data-enter].is-entering .emblem-mark { animation: strokeDraw 340ms var(--m-ease-enter) 260ms both; }
  .stage[data-enter].is-entering .emblem-mark.second { animation-delay: 340ms; }
  .stage[data-enter].is-entering h1 { animation: softFade 420ms var(--m-ease-enter) 180ms both; }
  .stage[data-enter].is-entering .subtitle { animation: softFade 400ms var(--m-ease-enter) 250ms both; }
  .stage[data-enter].is-entering :is(.account-card, .error-box) { animation: softFade 400ms var(--m-ease-enter) 310ms both; }
  .stage[data-enter].is-entering .actions { animation: softFade 400ms var(--m-ease-enter) 370ms both; }
  .stage[data-enter].is-entering .card-foot { animation: softFade 400ms var(--m-ease-enter) 430ms both; }
}
@keyframes softFade {
  from { opacity: 0; }
  to { opacity: 1; }
}`

const GRAPH_BG = `<svg class="bg-graph" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
  <g>
    <line x1="120" y1="190" x2="250" y2="270" pathLength="100"/>
    <line x1="250" y1="270" x2="175" y2="410" pathLength="100"/>
    <line x1="120" y1="190" x2="175" y2="410" pathLength="100"/>
    <line x1="175" y1="410" x2="86" y2="540" pathLength="100"/>
    <line x1="250" y1="270" x2="340" y2="175" pathLength="100"/>
    <circle class="g-node" cx="120" cy="190" r="4"/>
    <circle class="g-accent" cx="250" cy="270" r="5.5"/>
    <circle class="g-node" cx="175" cy="410" r="4.5"/>
    <circle class="g-node" cx="86" cy="540" r="3.5"/>
    <circle class="g-node" cx="340" cy="175" r="3.5"/>
  </g>
  <g>
    <line x1="940" y1="210" x2="1065" y2="305" pathLength="100"/>
    <line x1="1065" y1="305" x2="985" y2="475" pathLength="100"/>
    <line x1="985" y1="475" x2="1115" y2="565" pathLength="100"/>
    <line x1="940" y1="210" x2="875" y2="355" pathLength="100"/>
    <line x1="875" y1="355" x2="985" y2="475" pathLength="100"/>
    <circle class="g-node" cx="940" cy="210" r="4"/>
    <circle class="g-accent" cx="1065" cy="305" r="5.5"/>
    <circle class="g-node" cx="875" cy="355" r="3.5"/>
    <circle class="g-node" cx="985" cy="475" r="4.5"/>
    <circle class="g-node" cx="1115" cy="565" r="3.5"/>
  </g>
</svg>`

function initialOf(name: string, email: string): string {
  const src = (name || email || 'B').trim()
  const ch = [...src][0] ?? 'B'
  return ch.toUpperCase()
}

/** Builds the complete self-contained OAuth callback page for the system browser. */
export function authCallbackPage(opts: AuthPageOptions): string {
  const lang = opts.lang === 'en' ? 'en' : 'ru'
  const theme = opts.theme === 'light' || opts.theme === 'dark' ? opts.theme : 'auto'
  const c = COPY[lang]
  const name = (opts.profile?.name ?? '').trim()
  const email = (opts.profile?.email ?? '').trim()
  const hasAccount = opts.ok && !!(name || email)
  const rawErr = (opts.error ?? '').trim()
  const reason = rawErr ? (c.reasons[rawErr] ?? rawErr) : ''

  const emblemInner = opts.ok
    ? `<svg class="emblem-svg" viewBox="0 0 68 68" aria-hidden="true">
        <circle class="emblem-ring" cx="34" cy="34" r="30" pathLength="100"/>
        <path class="emblem-mark" d="M22.5 34.8 30.2 42.5 46 26.2" pathLength="100"/>
      </svg>`
    : `<svg class="emblem-svg" viewBox="0 0 68 68" aria-hidden="true">
        <circle class="emblem-ring" cx="34" cy="34" r="30" pathLength="100"/>
        <path class="emblem-mark" d="M25 25 43 43" pathLength="100"/>
        <path class="emblem-mark second" d="M43 25 25 43" pathLength="100"/>
      </svg>`

  const accountBlock = hasAccount
    ? `<div class="account-card" data-enter-step>
        <div class="avatar" aria-hidden="true">${esc(initialOf(name, email))}</div>
        <div class="account-meta">
          <div class="account-name">${esc(name || email)}</div>
          ${email ? `<div class="account-email">${esc(email)}</div>` : ''}
        </div>
        <span class="badge">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>
          ${esc(c.accountTag)}
        </span>
      </div>`
    : ''

  const errorBlock =
    !opts.ok && reason
      ? `<div class="error-box" role="alert" data-enter-step><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/></svg><span>${esc(reason)}</span></div>`
      : ''

  const closeFallbackRuOrEn = JSON.stringify({
    win: c.closeFallback('Ctrl+W'),
    mac: c.closeFallback('⌘W'),
  }).replace(/</g, '\\u003c')

  return `<!doctype html>
<html lang="${lang}" data-theme="${theme}" data-motion>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="robots" content="noindex">
  <title>${esc(opts.ok ? c.titleOk : c.titleErr)}</title>
  <link rel="icon" type="image/svg+xml" href="${FAVICON}">
  <style>${CSS}</style>
  <script>document.documentElement.classList.add('m-enter');setTimeout(function(){document.documentElement.classList.add('m-enter-done');},700);</script>
</head>
<body>
  <main class="stage ${opts.ok ? 'is-ok' : 'is-err'}" data-enter>
    <div class="bg-grid" aria-hidden="true"></div>
    <div class="bg-aura" aria-hidden="true"></div>
    ${GRAPH_BG}

    <section class="card" aria-live="polite">
      <header class="card-bar">
        <div class="brand">
          <span class="brand-mark" aria-hidden="true"></span>
          <span>Bedrock</span>
        </div>
        <div class="status-pill">
          <span class="dot ${opts.ok ? 'online' : 'err'}" aria-hidden="true"></span>
          <span>${esc(opts.ok ? c.statusOk : c.statusErr)}</span>
        </div>
        <div class="card-accent-line" aria-hidden="true"></div>
      </header>

      <div class="card-body">
        <div class="emblem">
          ${opts.ok ? '<span class="emblem-ripple" aria-hidden="true"></span>' : ''}
          <div class="emblem-core">${emblemInner}</div>
        </div>

        <h1>${esc(opts.ok ? c.headingOk : c.headingErr)}</h1>
        <p class="subtitle" data-enter-step>${esc(opts.ok ? c.subtitleOk : c.subtitleErr)}</p>

        ${accountBlock}
        ${errorBlock}

        <div class="actions" data-enter-step>
          <button type="button" class="btn ${opts.ok ? 'btn-primary' : 'btn-secondary'}" id="close-tab">
            <span>${esc(c.closeBtn)}</span>
          </button>
          <p class="hint" id="close-hint"${opts.ok ? ' hidden' : ''}>${opts.ok ? '' : esc(c.retryHint)}</p>
        </div>
      </div>

      <footer class="card-foot" data-enter-step>
        <span class="foot-meta">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
          <span>${esc(c.footerLeft)}</span>
        </span>
        <span class="foot-shortcut"><kbd id="close-kbd">Ctrl+W</kbd><span>${esc(c.footerClose)}</span></span>
      </footer>
    </section>
  </main>
  <script>
    (function () {
      var html = document.documentElement;
      var stage = document.querySelector('.stage[data-enter]');
      var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      var EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

      function maskWords(h1) {
        var own = document.createDocumentFragment();
        while (h1.firstChild) own.appendChild(h1.firstChild);
        var copy = own.cloneNode(true);
        var words = [];
        function walk(node) {
          Array.prototype.slice.call(node.childNodes).forEach(function (n) {
            if (n.nodeType === 1) return walk(n);
            if (n.nodeType !== 3) return;
            var frag = document.createDocumentFragment();
            n.textContent.split(/(\\s+)/).forEach(function (part) {
              if (!part) return;
              if (/^\\s+$/.test(part)) { frag.appendChild(document.createTextNode(part)); return; }
              var w = document.createElement('span');
              var inner = document.createElement('span');
              w.className = 'm-w';
              w.setAttribute('aria-hidden', 'true');
              inner.className = 'm-w__in';
              inner.textContent = part;
              w.appendChild(inner);
              frag.appendChild(w);
              words.push(w);
            });
            n.parentNode.replaceChild(frag, n);
          });
        }
        walk(copy);
        var hadLabel = h1.hasAttribute('aria-label');
        if (!hadLabel) h1.setAttribute('aria-label', own.textContent.replace(/\\s+/g, ' ').trim());
        h1.appendChild(copy);
        var lines = [];
        var top = null;
        words.forEach(function (w) {
          var t = w.getBoundingClientRect().top;
          if (top === null || Math.abs(t - top) > 3) { lines.push([]); top = t; }
          lines[lines.length - 1].push(w.firstChild);
        });
        return {
          lines: lines,
          restore: function () {
            h1.replaceChildren(own);
            if (!hadLabel) h1.removeAttribute('aria-label');
          },
        };
      }

      function runEntrance() {
        if (!stage) return;
        if (!html.classList.contains('m-enter')) {
          stage.classList.add('is-entered');
          return;
        }
        if (reduced || typeof Element.prototype.animate !== 'function') {
          requestAnimationFrame(function () {
            stage.classList.add('is-entering');
            setTimeout(function () {
              stage.classList.remove('is-entering');
              stage.classList.add('is-entered');
            }, 880);
          });
          return;
        }
        var h1 = stage.querySelector('h1');
        var steps = Array.prototype.slice.call(stage.querySelectorAll('[data-enter-step]'));
        var masks = null;
        var anims = [];
        var over = false;
        function finish() {
          if (over) return;
          over = true;
          anims.forEach(function (a) { try { a.cancel(); } catch (e) {} });
          if (masks) masks.restore();
          stage.classList.remove('is-entering');
          stage.classList.add('is-entered');
        }
        requestAnimationFrame(function () {
          requestAnimationFrame(function () {
            if (over) return;
            masks = h1 ? maskWords(h1) : null;
            stage.classList.add('is-entering');
            var lines = masks && masks.lines.length ? masks.lines : (h1 ? [[h1]] : []);
            var lineStep = Math.min(80, 240 / Math.max(1, lines.length - 1));
            lines.forEach(function (ws, k) {
              ws.forEach(function (w) {
                anims.push(w.animate(
                  masks
                    ? [{ transform: 'translateY(calc(100% + 0.2em))' }, { transform: 'none' }]
                    : [{ transform: 'translateY(0.35em)', opacity: 0 }, { transform: 'none', opacity: 1 }],
                  { duration: 700, delay: 180 + k * lineStep, easing: EASE, fill: 'both' }
                ));
              });
            });
            var after = 180 + Math.max(0, lines.length - 1) * lineStep + 180;
            steps.forEach(function (el, idx) {
              var timing = { duration: 520, delay: after + idx * 65, easing: EASE, fill: 'both' };
              anims.push(
                el.animate([{ opacity: 0 }, { opacity: 1 }], timing),
                el.animate([{ transform: 'translateY(12px)' }, { transform: 'none' }], timing)
              );
            });
            var settle = new Promise(function (r) { setTimeout(r, 1180); });
            Promise.all(anims.map(function (a) { return a.finished; }).concat([settle])).then(finish, finish);
          });
        });
        setTimeout(finish, 2400);
      }

      // Load Onest + JetBrains Mono asynchronously without ever blocking initial paint or the entrance animation.
      var fontLink = document.createElement('link');
      fontLink.rel = 'stylesheet';
      fontLink.href = 'https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500&family=Onest:wght@400;500;600;700&display=swap';
      document.head.appendChild(fontLink);

      runEntrance();

      var mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
      var msg = ${closeFallbackRuOrEn};
      var kbd = document.getElementById('close-kbd');
      if (kbd && mac) kbd.textContent = '⌘W';
      var btn = document.getElementById('close-tab');
      var hint = document.getElementById('close-hint');
      function tryClose() {
        window.close();
        setTimeout(function () {
          if (!window.closed && hint) {
            hint.textContent = mac ? msg.mac : msg.win;
            hint.hidden = false;
          }
        }, 160);
      }
      if (btn) btn.addEventListener('click', tryClose);
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') tryClose();
      });
    })();
  </script>
</body>
</html>`
}
