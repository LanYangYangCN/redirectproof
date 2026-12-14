// 公开 API。src/ 下每个模块都必须在这里出现（scripts/check-rules-sync.mjs 会核对）。

export { codePointWidth, displayWidth, padEnd, padStart, truncate, row, columnWidths } from './text.mjs';

export {
  UrlError,
  parseAbsolute,
  resolveLocation,
  originOf,
  schemeOf,
  hasUserinfo,
  isPlaintext,
  withoutFragment,
  pathAndQuery,
  sameOrigin,
} from './urls.mjs';

export {
  REDIRECT_STATUSES,
  BODY_HEADER_NAMES,
  DEFAULT_MAX_REDIRECTS,
  BODY_KINDS,
  isRedirectStatus,
  transformMethod,
  methodChanges,
  isReplayableBody,
} from './methods.mjs';

export { LAYERS, RULES, ruleOf, layerOf } from './rules.mjs';

export {
  VERDICTS,
  VERDICT_LABEL,
  EXIT_CODES,
  ABSTAIN_CODES,
  BROKEN_CODES,
  UNSAFE_CODES,
  DEGRADED_CODES,
  UNVERIFIABLE_DIMENSIONS,
  verdictOfCode,
  mergeVerdict,
  exitCodeOf,
} from './verdict.mjs';

export { SpecError, normalizeSpec } from './spec.mjs';

export { analyze } from './model.mjs';

export { verify, applyVerify } from './verify.mjs';

export { stepRows, renderCheck, renderVerify, renderRules, renderExit, toJson } from './report.mjs';

export { VERSION, USAGE, main } from './cli.mjs';
