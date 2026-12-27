/**
 * Named, parameterized BigQuery queries for the admin dashboard. No user input is ever interpolated:
 * values arrive only as query parameters (@from, @to, @synth, @device, @name, @day). `${EVENTS}` and friends
 * are replaced once at construction with trusted project/dataset names.
 *
 * Every query reads `events` with a partition filter and de-duplicates by id in the same SELECT
 * (Pub/Sub is at-least-once). Synthetic (admin/smoke/seed) traffic is excluded unless @synth is true.
 */
export type ParamType = 'DATE' | 'BOOL' | 'STRING' | 'INT64';
export interface QueryDef {
  sql: string;
  params: Record<string, ParamType>;
}

/** Organic traffic: not synthetic and not the daily-scan job (`_src` = 'scan'). Public-stats queries keep scan traffic (owner decision D-32). */
const ORGANIC = `(NOT IFNULL(synthetic, FALSE) AND IFNULL(JSON_VALUE(props, '$._src'), '') <> 'scan')`;
const RANGE = { from: 'DATE', to: 'DATE', synth: 'BOOL' } as const;
const E = (extra = '') => `WITH e AS (
  SELECT * FROM \${EVENTS}
  WHERE DATE(ts) BETWEEN @from AND @to AND (@synth OR ${ORGANIC}) ${extra}
  QUALIFY ROW_NUMBER() OVER (PARTITION BY id ORDER BY ts) = 1
)`;
const J = (path: string) => `JSON_VALUE(props, '$.${path}')`;
const F = (path: string) => `SAFE_CAST(JSON_VALUE(props, '$.${path}') AS FLOAT64)`;

const R = (extra = '') => `WITH r AS (
  SELECT * FROM \${REVIEW_LATEST} WHERE DATE(snapshot_ts) BETWEEN @from AND @to AND IFNULL(method, 'heuristic') = @method ${extra}
)`;
const CMP = {
  from: 'DATE',
  to: 'DATE',
  synth: 'BOOL',
  cls: 'STRING',
  quadrant: 'STRING',
  method: 'STRING',
} as const;
const HA = `reviewer_class IN ('human', 'ai')`;

const q = (sql: string, params: QueryDef['params'] = RANGE): QueryDef => ({ sql, params });

/** Public-statistics queries: fixed windows, NO parameters, always exclude synthetic traffic and non-counting reports. */
const PUB = (days: number, name = 'analyze_success') => `WITH e AS (
  SELECT * FROM \${EVENTS}
  WHERE DATE(ts) >= DATE_SUB(CURRENT_DATE(), INTERVAL ${days} DAY) AND name = '${name}' AND NOT IFNULL(synthetic, FALSE)
    ${name === 'analyze_success' ? `AND ${J('counts_toward_stats')} = 'true'` : `AND ${J('cache_hit')} = 'false'`} AND report_id IS NOT NULL
  QUALIFY ROW_NUMBER() OVER (PARTITION BY report_id ORDER BY ts) = 1
)`;
const PUB_PARAMS: QueryDef['params'] = {};

export const QUERIES: Record<string, QueryDef> = {
  'overview.daily': q(`${E()}
SELECT DATE(ts) AS day, COUNT(DISTINCT visitor_id) AS visitors, COUNT(DISTINCT session_id) AS sessions,
  COUNTIF(name = 'analyze_success') AS analyses, COUNTIF(name = 'analyze_error') AS errors,
  COUNTIF(name = 'repo_scan_success' AND ${J('page')} = '1') AS scans
FROM e GROUP BY day ORDER BY day`),

  'overview.kpis': q(
    `WITH e AS (
  SELECT * FROM \${EVENTS}
  WHERE DATE(ts) BETWEEN DATE_SUB(@to, INTERVAL 29 DAY) AND @to AND (@synth OR ${ORGANIC})
  QUALIFY ROW_NUMBER() OVER (PARTITION BY id ORDER BY ts) = 1
)
SELECT COUNT(DISTINCT IF(DATE(ts) = @to, visitor_id, NULL)) AS dau,
  COUNT(DISTINCT IF(DATE(ts) >= DATE_SUB(@to, INTERVAL 6 DAY), visitor_id, NULL)) AS wau,
  COUNT(DISTINCT visitor_id) AS mau,
  COUNT(DISTINCT IF(DATE(ts) >= @from, session_id, NULL)) AS sessions,
  COUNTIF(DATE(ts) >= @from AND name = 'analyze_success') AS analyses,
  COUNTIF(DATE(ts) >= @from AND name = 'analyze_error') AS errors
FROM e`,
  ),

  'overview.newret': q(
    `WITH v AS (
  SELECT visitor_id, MIN(DATE(ts)) AS first_day, MAX(DATE(ts)) AS last_day FROM \${EVENTS}
  WHERE DATE(ts) BETWEEN DATE_SUB(@from, INTERVAL 90 DAY) AND @to AND visitor_id IS NOT NULL AND (@synth OR ${ORGANIC})
  GROUP BY visitor_id
)
SELECT COUNTIF(first_day >= @from) AS new_visitors, COUNTIF(first_day < @from) AS returning_visitors FROM v WHERE last_day >= @from`,
  ),

  'overview.sources': q(`${E("AND name = 'session_start'")}
SELECT IFNULL(referrer_host, '(direct)') AS source, COUNT(DISTINCT session_id) AS sessions FROM e GROUP BY 1 ORDER BY 2 DESC LIMIT 15`),

  'overview.devices': q(`${E("AND name = 'session_start'")}
SELECT 'device' AS dim, IFNULL(device_class, 'unknown') AS value, COUNT(DISTINCT session_id) AS sessions FROM e GROUP BY 2
UNION ALL SELECT 'browser', IFNULL(browser, 'unknown'), COUNT(DISTINCT session_id) FROM e GROUP BY 2
UNION ALL SELECT 'os', IFNULL(os, 'unknown'), COUNT(DISTINCT session_id) FROM e GROUP BY 2
UNION ALL SELECT 'timezone', IFNULL(tz, 'unknown'), COUNT(DISTINCT session_id) FROM e GROUP BY 2
ORDER BY dim, sessions DESC`),

  'funnel.steps': q(
    `${E()}, s AS (
  SELECT session_id,
    MIN(IF(name = 'page_view', ts, NULL)) AS t_visit,
    MIN(IF(name IN ('analyze_submit', 'repo_scan_submit'), ts, NULL)) AS t_submit,
    MIN(IF(name IN ('analyze_result', 'repo_scan_result') AND ${J('ok')} = 'true', ts, NULL)) AS t_success,
    MIN(IF(name IN ('finding_expand', 'tab_switch', 'checklist_toggle', 'queue_row_click', 'queue_row_expand', 'deep_analyze_click'), ts, NULL)) AS t_engaged,
    MIN(IF(name IN ('copy_markdown', 'export_json', 'copy_link', 'open_on_github', 'copy_checklist', 'queue_export', 'scan_share'), ts, NULL)) AS t_output,
    MIN(IF(name = 'feedback_useful', ts, NULL)) AS t_feedback
  FROM e WHERE session_id IS NOT NULL AND (@device = '' OR device_class = @device) GROUP BY session_id
)
SELECT COUNT(t_visit) AS visit, COUNT(t_submit) AS submit, COUNT(t_success) AS success, COUNT(t_engaged) AS engaged,
  COUNT(t_output) AS output, COUNT(t_feedback) AS feedback,
  APPROX_QUANTILES(TIMESTAMP_DIFF(t_submit, t_visit, SECOND), 2)[OFFSET(1)] AS med_visit_to_submit_s,
  APPROX_QUANTILES(TIMESTAMP_DIFF(t_success, t_submit, SECOND), 2)[OFFSET(1)] AS med_submit_to_success_s,
  APPROX_QUANTILES(TIMESTAMP_DIFF(t_engaged, t_success, SECOND), 2)[OFFSET(1)] AS med_success_to_engaged_s,
  APPROX_QUANTILES(TIMESTAMP_DIFF(t_output, t_engaged, SECOND), 2)[OFFSET(1)] AS med_engaged_to_output_s
FROM s`,
    { ...RANGE, device: 'STRING' },
  ),

  'funnel.by_device': q(`${E()}
SELECT IFNULL(device_class, 'unknown') AS device, COUNT(DISTINCT IF(name = 'page_view', session_id, NULL)) AS visit,
  COUNT(DISTINCT IF(name IN ('analyze_submit', 'repo_scan_submit'), session_id, NULL)) AS submit,
  COUNT(DISTINCT IF(name IN ('analyze_result', 'repo_scan_result') AND ${J('ok')} = 'true', session_id, NULL)) AS success
FROM e WHERE session_id IS NOT NULL GROUP BY 1 ORDER BY visit DESC`),

  'retention.cohorts': q(
    `WITH v AS (
  SELECT DISTINCT visitor_id, DATE(ts) AS d FROM \${EVENTS}
  WHERE DATE(ts) >= DATE_SUB(@from, INTERVAL 60 DAY) AND visitor_id IS NOT NULL AND NOT IFNULL(gpc, FALSE) AND (@synth OR ${ORGANIC})
), f AS (SELECT visitor_id, MIN(d) AS first_day FROM v GROUP BY 1)
SELECT f.first_day AS cohort, COUNT(DISTINCT f.visitor_id) AS size,
  COUNT(DISTINCT IF(DATE_DIFF(v.d, f.first_day, DAY) = 1, v.visitor_id, NULL)) AS d1,
  COUNT(DISTINCT IF(DATE_DIFF(v.d, f.first_day, DAY) = 7, v.visitor_id, NULL)) AS d7,
  COUNT(DISTINCT IF(DATE_DIFF(v.d, f.first_day, DAY) = 30, v.visitor_id, NULL)) AS d30
FROM f JOIN v USING (visitor_id) WHERE f.first_day BETWEEN @from AND @to GROUP BY 1 ORDER BY 1 DESC`,
    { from: 'DATE', to: 'DATE', synth: 'BOOL' },
  ),

  'checks.fire':
    q(`${E("AND name = 'api_analyze'")}, a AS (SELECT props FROM e WHERE ${J('cache_hit')} = 'false')
SELECT check_id, COUNT(*) AS fired, (SELECT COUNT(*) FROM a) AS total FROM a, UNNEST(JSON_VALUE_ARRAY(props, '$.checks_fired')) AS check_id GROUP BY 1 ORDER BY 2 DESC`),

  'checks.expand': q(`${E("AND name = 'finding_expand'")}
SELECT ${J('check')} AS check_id, COUNT(*) AS expands, COUNT(DISTINCT session_id) AS sessions FROM e GROUP BY 1 ORDER BY 2 DESC`),

  'checks.feedback': q(`${E("AND name = 'feedback_useful'")}
SELECT ${J('vote')} AS vote, IFNULL(tag, '(none)') AS tag, COUNT(*) AS n FROM e LEFT JOIN UNNEST(JSON_VALUE_ARRAY(props, '$.tags')) AS tag GROUP BY 1, 2 ORDER BY 3 DESC`),

  'performance.latency':
    q(`${E("AND name = 'api_analyze'")}, a AS (SELECT props FROM e WHERE ${J('cache_hit')} = 'false'),
m AS (
  SELECT 'total' AS stage, ${F('total_ms')} AS v FROM a UNION ALL SELECT 'github_pull', ${F('github_pull_ms')} FROM a
  UNION ALL SELECT 'github_files', ${F('github_files_ms')} FROM a UNION ALL SELECT 'registry', ${F('registry_ms')} FROM a
  UNION ALL SELECT 'scan', ${F('scan_ms')} FROM a UNION ALL SELECT 'persist', ${F('persist_ms')} FROM a
)
SELECT stage, COUNT(v) AS n, APPROX_QUANTILES(v, 100)[OFFSET(50)] AS p50, APPROX_QUANTILES(v, 100)[OFFSET(95)] AS p95,
  APPROX_QUANTILES(v, 100)[OFFSET(99)] AS p99 FROM m WHERE v IS NOT NULL GROUP BY stage ORDER BY p95 DESC`),

  'performance.cache': q(`${E("AND name = 'api_analyze'")}
SELECT COUNTIF(${J('cache_hit')} = 'true') AS hits, COUNTIF(${J('cache_hit')} = 'false') AS misses,
  MIN(${F('github_rate_remaining')}) AS min_github_remaining FROM e`),

  'performance.vitals': q(`${E("AND name = 'web_vitals'")}
SELECT COUNT(*) AS n, APPROX_QUANTILES(${F('lcp')}, 4)[OFFSET(3)] AS lcp_p75, APPROX_QUANTILES(${F('cls')}, 4)[OFFSET(3)] AS cls_p75,
  APPROX_QUANTILES(${F('inp')}, 4)[OFFSET(3)] AS inp_p75, APPROX_QUANTILES(${F('ttfb')}, 4)[OFFSET(3)] AS ttfb_p75 FROM e`),

  'errors.api': q(`${E("AND name IN ('analyze_error', 'repo_scan_error')")}
SELECT name, COALESCE(${J('error_code')}, ${J('code')}) AS code, ${J('stage')} AS stage, COUNT(*) AS n FROM e GROUP BY 1, 2, 3 ORDER BY n DESC`),

  'errors.client': q(`${E("AND name = 'client_error'")}
SELECT ${J('hash')} AS error_hash, ANY_VALUE(${J('frame')}) AS frame, COUNT(*) AS n, COUNT(DISTINCT session_id) AS sessions, MAX(ts) AS last_seen
FROM e GROUP BY 1 ORDER BY n DESC LIMIT 25`),

  'errors.daily': q(`${E("AND name IN ('analyze_error', 'client_error', 'repo_scan_error')")}
SELECT DATE(ts) AS day, name, COUNT(*) AS n FROM e GROUP BY 1, 2 ORDER BY 1`),

  'usage.repos': q(`${E("AND name = 'api_analyze'")}
SELECT ${J('owner')} AS owner, ${J('repo')} AS repo, COUNT(*) AS analyses FROM e WHERE ${J('owner')} IS NOT NULL GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 25`),

  'usage.orgs': q(`${E("AND name = 'api_analyze'")}
SELECT ${J('owner')} AS owner, COUNT(*) AS analyses, COUNT(DISTINCT ${J('repo')}) AS repos FROM e WHERE ${J('owner')} IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 15`),

  'usage.scores': q(`${E("AND name = 'analyze_success'")}
SELECT CAST(FLOOR(${F('score')} / 10) * 10 AS INT64) AS bucket, COUNT(*) AS n,
  COUNTIF(${J('ai_signal')} = 'true') AS ai FROM e GROUP BY 1 ORDER BY 1`),

  'usage.sizes': q(`${E("AND name = 'analyze_success'")}
SELECT CASE WHEN ${F('loc_effective')} <= 50 THEN '0-50' WHEN ${F('loc_effective')} <= 200 THEN '51-200' WHEN ${F('loc_effective')} <= 1000 THEN '201-1000' ELSE '1000+' END AS size_band,
  COUNT(*) AS n FROM e GROUP BY 1 ORDER BY MIN(${F('loc_effective')})`),

  'usage.languages': q(`${E("AND name = 'analyze_success'")}
SELECT ${J('language')} AS language, COUNT(*) AS n, COUNTIF(${J('ai_signal')} = 'true') AS ai FROM e GROUP BY 1 ORDER BY 2 DESC LIMIT 12`),

  'demand.signals': q(`${E()}
SELECT COUNTIF(name IN ('analyze_error', 'repo_scan_error') AND COALESCE(${J('error_code')}, ${J('code')}) = 'NOT_FOUND_OR_PRIVATE') AS private_attempts,
  COUNTIF(name = 'analyze_error' AND ${J('error_code')} = 'INVALID_URL') AS non_github_urls,
  COUNTIF(name = 'analyze_error' AND ${J('error_code')} IN ('NOT_A_PR', 'NOT_A_REPO')) AS wrong_url_type,
  COUNTIF(name = 'feedback_useful' AND 'missed_issue' IN UNNEST(JSON_VALUE_ARRAY(props, '$.tags'))) AS missed_issue_feedback,
  COUNT(DISTINCT IF(name = 'copy_markdown', session_id, NULL)) AS markdown_sessions,
  COUNT(DISTINCT IF(name = 'report_view', session_id, NULL)) AS report_sessions,
  COUNT(DISTINCT IF(name IN ('queue_export', 'export_json'), session_id, NULL)) AS export_sessions FROM e`),

  'cost.daily': q(`${E()}
SELECT DATE(ts) AS day, COUNT(*) AS events, SUM(BYTE_LENGTH(TO_JSON_STRING(e))) AS approx_bytes,
  COUNTIF(name = 'api_analyze') AS analyses, COUNTIF(name = 'api_analyze' AND ${J('cache_hit')} = 'true') AS cache_hits,
  COUNTIF(name = 'repo_scan_success') AS scan_pages, SUM(IF(name = 'repo_scan_success', ${F('graphql_cost')}, 0)) AS graphql_points,
  MIN(IF(name = 'api_analyze', ${F('github_rate_remaining')}, NULL)) AS min_rest_remaining,
  COUNTIF(name = 'repo_scan_error' AND ${J('code')} = 'SCAN_BUDGET_LOW') AS budget_low
FROM e GROUP BY 1 ORDER BY 1`),

  'cost.names': q(`${E()}
SELECT name, COUNT(*) AS n FROM e GROUP BY 1 ORDER BY 2 DESC LIMIT 40`),

  'social.exp': q(`${E()}, s AS (
  SELECT session_id, ANY_VALUE(exp_stats) AS exp,
    LOGICAL_OR(name IN ('analyze_submit', 'repo_scan_submit')) AS submitted,
    LOGICAL_OR(name IN ('analyze_result', 'repo_scan_result') AND ${J('ok')} = 'true') AS succeeded,
    LOGICAL_OR(name IN ('finding_expand', 'tab_switch', 'checklist_toggle', 'queue_row_click', 'copy_markdown', 'export_json', 'copy_link')) AS engaged
  FROM e WHERE session_id IS NOT NULL AND exp_stats IS NOT NULL GROUP BY 1
)
SELECT exp, COUNT(*) AS sessions, COUNTIF(submitted) AS submitted, COUNTIF(succeeded) AS succeeded, COUNTIF(engaged) AS engaged FROM s GROUP BY 1`),

  'scans.funnel': q(`${E()}
SELECT COUNT(DISTINCT IF(name = 'repo_scan_submit', session_id, NULL)) AS submit,
  COUNT(DISTINCT IF(name = 'repo_scan_result' AND ${J('ok')} = 'true', session_id, NULL)) AS success,
  COUNT(DISTINCT IF(name IN ('queue_row_click', 'queue_row_expand'), session_id, NULL)) AS row_engaged,
  COUNT(DISTINCT IF(name = 'deep_analyze_click' AND ${J('source')} = 'manual', session_id, NULL)) AS deep_manual,
  COUNT(DISTINCT IF(name IN ('queue_export', 'scan_share'), session_id, NULL)) AS export_share FROM e`),

  'scans.repos': q(`${E("AND name = 'repo_scan_success'")}
SELECT ${J('owner')} AS owner, ${J('repo')} AS repo, COUNT(*) AS pages, MAX(${F('scanned')}) AS scanned, MAX(${F('open_total')}) AS open_total,
  LOGICAL_OR(${J('truncated')} = 'true') AS truncated FROM e GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 25`),

  'scans.quota': q(`${E()}
SELECT SUM(IF(name = 'repo_scan_success', ${F('graphql_cost')}, 0)) AS graphql_points, MIN(IF(name = 'repo_scan_success', ${F('remaining')}, NULL)) AS min_graphql_remaining,
  COUNTIF(name = 'repo_scan_success' AND ${J('cache_hit')} = 'true') AS cache_hits, COUNTIF(name = 'repo_scan_success') AS responses,
  COUNTIF(name = 'repo_scan_error' AND ${J('code')} = 'SCAN_BUDGET_LOW') AS budget_low,
  APPROX_QUANTILES(IF(name = 'repo_scan_success' AND ${J('page')} = '1', ${F('duration_ms')}, NULL), 2)[OFFSET(1)] AS median_first_page_ms,
  COUNTIF(name = 'repo_scan_success' AND ${J('page')} = '1' AND ${J('truncated')} = 'true') AS truncated FROM e`),

  'scans.filters': q(`${E("AND name IN ('queue_filter_change', 'queue_sort')")}
SELECT name, COALESCE(${J('filter')}, ${J('key')}) AS what, COUNT(*) AS n FROM e GROUP BY 1, 2 ORDER BY 3 DESC`),

  'export.events': q(
    `${E("AND (@name = '' OR name = @name)")}
SELECT id, ts, name, visitor_id, session_id, workflow_id, seq, path, referrer_host, utm, tz, locale, device_class, browser, os, viewport,
  app_version, report_id, gpc, exp_stats, synthetic, TO_JSON_STRING(props) AS props FROM e ORDER BY ts LIMIT 100000`,
    { ...RANGE, name: 'STRING' },
  ),

  'compare.summary': q(
    `${R()}
SELECT reviewer_class AS cls, COUNT(DISTINCT IF(reviewer_present, report_id, NULL)) AS prs_reviewed,
  COUNTIF(side = 'ours' AND quadrant = 'both') AS both_pairs, COUNTIF(side = 'ours' AND quadrant = 'ours_only') AS ours_only,
  COUNTIF(side = 'ours' AND quadrant = 'weak_match') AS weak_ours, COUNTIF(side = 'reviewer' AND quadrant = 'reviewer_only_in_scope') AS reviewer_in_scope,
  COUNTIF(side = 'reviewer' AND quadrant = 'reviewer_only_out_scope') AS reviewer_out_scope, COUNTIF(side = 'reviewer' AND quadrant = 'outdated') AS outdated,
  COUNTIF(side = 'reviewer' AND quadrant = 'weak_match') AS weak_reviewer
FROM r WHERE ${HA} GROUP BY 1`,
    CMP,
  ),

  'compare.by_check': q(
    `${R()}
SELECT check_id, reviewer_class AS cls, COUNTIF(quadrant IS NOT NULL) AS evaluated, COUNTIF(quadrant = 'both') AS both_pairs,
  COUNTIF(quadrant = 'ours_only') AS ours_only, COUNTIF(quadrant = 'weak_match') AS weak
FROM r WHERE side = 'ours' AND ${HA} GROUP BY 1, 2 ORDER BY evaluated DESC`,
    CMP,
  ),

  'compare.by_category': q(
    `${R()}
SELECT category, reviewer_class AS cls, ANY_VALUE(covered) AS covered, COUNT(*) AS n, COUNTIF(quadrant = 'both') AS matched,
  COUNTIF(quadrant = 'outdated') AS outdated, COUNTIF(quadrant LIKE 'reviewer_only%') AS reviewer_only
FROM r WHERE side = 'reviewer' AND ${HA} GROUP BY 1, 2 ORDER BY reviewer_only DESC, n DESC LIMIT 60`,
    CMP,
  ),

  'compare.by_reviewer': q(
    `${R()}
SELECT reviewer_name AS product, COUNT(DISTINCT report_id) AS prs, COUNT(*) AS comments, COUNTIF(quadrant = 'both') AS matched,
  COUNTIF(quadrant LIKE 'reviewer_only%') AS reviewer_only, COUNTIF(quadrant = 'outdated') AS outdated
FROM r WHERE side = 'reviewer' AND reviewer_class = 'ai' AND reviewer_name IS NOT NULL GROUP BY 1 ORDER BY comments DESC`,
    CMP,
  ),

  'compare.slices': q(
    `${R()}, b AS (
  SELECT report_id, reviewer_class AS cls, side, quadrant, DATE(snapshot_ts) AS day, pr_size_band, ecosystem, pr_ai_authored, owner
  FROM r WHERE ${HA} AND quadrant IS NOT NULL
)
SELECT dim, value, cls, COUNT(DISTINCT report_id) AS prs, COUNTIF(side = 'ours' AND quadrant = 'both') AS both_pairs,
  COUNTIF(side = 'ours' AND quadrant = 'ours_only') AS ours_only, COUNTIF(side = 'reviewer' AND quadrant LIKE 'reviewer_only%') AS reviewer_only
FROM (
  SELECT 'day' AS dim, CAST(day AS STRING) AS value, * EXCEPT (day, pr_size_band, ecosystem, pr_ai_authored, owner) FROM b
  UNION ALL SELECT 'size', pr_size_band, * EXCEPT (day, pr_size_band, ecosystem, pr_ai_authored, owner) FROM b
  UNION ALL SELECT 'language', ecosystem, * EXCEPT (day, pr_size_band, ecosystem, pr_ai_authored, owner) FROM b
  UNION ALL SELECT 'ai_authored', CAST(pr_ai_authored AS STRING), * EXCEPT (day, pr_size_band, ecosystem, pr_ai_authored, owner) FROM b
  UNION ALL SELECT 'owner', owner, * EXCEPT (day, pr_size_band, ecosystem, pr_ai_authored, owner) FROM b
) GROUP BY 1, 2, 3 ORDER BY dim, value, cls`,
    CMP,
  ),

  'compare.coverage': q(
    `${R()}, a AS (
  SELECT DISTINCT report_id FROM \${EVENTS}
  WHERE DATE(ts) BETWEEN @from AND @to AND name = 'api_analyze' AND (@synth OR ${ORGANIC}) AND report_id IS NOT NULL
), c AS (
  SELECT report_id, LOGICAL_OR(reviewer_class = 'human' AND reviewer_present) AS h, LOGICAL_OR(reviewer_class = 'ai' AND reviewer_present) AS ai FROM r GROUP BY 1
)
SELECT (SELECT COUNT(*) FROM a) AS analyzed, COUNTIF(h) AS human_reviewed, COUNTIF(ai) AS ai_reviewed,
  (SELECT COUNT(*) FROM r WHERE side = 'reviewer' AND ${HA}) AS reviewer_items,
  (SELECT COUNTIF(outdated) FROM r WHERE side = 'reviewer' AND ${HA}) AS outdated_items FROM c`,
    CMP,
  ),

  'compare.unknown_bots': q(
    `${R()}
SELECT reviewer_name AS bot, COUNT(DISTINCT report_id) AS prs FROM r WHERE reviewer_class = 'unknown' GROUP BY 1 ORDER BY 2 DESC LIMIT 50`,
    CMP,
  ),

  'compare.items': q(
    `${R()}
SELECT item_id, owner, repo, pr_number, side, reviewer_class AS cls, reviewer_name, check_id, category, severity, path, line, quadrant, match_confidence, comment_url,
  CAST(snapshot_ts AS STRING) AS snapshot_ts
FROM r WHERE ${HA} AND quadrant IS NOT NULL AND (@cls = '' OR reviewer_class = @cls) AND (@quadrant = '' OR quadrant = @quadrant)
ORDER BY snapshot_ts DESC LIMIT 200`,
    CMP,
  ),

  'public.core': q(
    `${PUB(30)}
SELECT COUNT(*) AS n, COUNTIF(${J('ai_signal')} = 'true') AS n_ai, COUNTIF(${J('ai_signal')} != 'true') AS n_other,
  COUNTIF(${J('ai_signal')} = 'true' AND ${J('test_gap')} = 'true') AS gap_ai, COUNTIF(${J('ai_signal')} != 'true' AND ${J('test_gap')} = 'true') AS gap_other,
  COUNT(${F('top3_risk_share')}) AS n_top3, APPROX_QUANTILES(${F('top3_risk_share')}, 2 IGNORE NULLS)[OFFSET(1)] AS top3_median,
  APPROX_QUANTILES(${F('score')}, 2)[OFFSET(1)] AS score_median,
  APPROX_QUANTILES(IF(${J('ai_signal')} = 'true', ${F('score')}, NULL), 2 IGNORE NULLS)[OFFSET(1)] AS score_median_ai,
  APPROX_QUANTILES(IF(${J('ai_signal')} != 'true', ${F('score')}, NULL), 2 IGNORE NULLS)[OFFSET(1)] AS score_median_other,
  SUM(IFNULL(${F('nonexistent_deps')}, 0)) AS phantom_deps, COUNTIF(IFNULL(${F('nonexistent_deps')}, 0) > 0) AS phantom_reports,
  SUM(IFNULL(${F('secrets_count')}, 0)) AS secrets, COUNTIF(IFNULL(${F('secrets_count')}, 0) > 0) AS secret_reports,
  MIN(DATE(ts)) AS since FROM e`,
    PUB_PARAMS,
  ),

  'public.hist': q(
    `${PUB(30)}
SELECT LEAST(CAST(FLOOR(${F('score')} / 10) AS INT64), 9) AS bucket, COUNT(*) AS n FROM e GROUP BY 1 ORDER BY 1`,
    PUB_PARAMS,
  ),

  'public.pulse': q(
    `${PUB(7)}
SELECT DATE(ts) AS day, COUNT(*) AS n, MAX(ts) AS last_ts, COUNTIF(ts >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 24 HOUR)) AS last24h FROM e GROUP BY 1 ORDER BY 1`,
    PUB_PARAMS,
  ),

  'public.top_check': q(
    `${PUB(7, 'api_analyze')}, tot AS (SELECT COUNT(*) AS total FROM e)
SELECT check_id, COUNT(*) AS fired, ANY_VALUE(tot.total) AS total FROM e CROSS JOIN tot, UNNEST(JSON_VALUE_ARRAY(props, '$.checks_fired')) AS check_id
GROUP BY 1 ORDER BY fired DESC LIMIT 1`,
    PUB_PARAMS,
  ),

  'public.totals': q(
    `${PUB(90, 'api_analyze')}
SELECT COUNT(*) AS reports, COUNT(DISTINCT CONCAT(${J('owner')}, '/', ${J('repo')})) AS repos, MIN(DATE(ts)) AS since FROM e`,
    PUB_PARAMS,
  ),

  'public.ticker': q(
    `${PUB(2)}
SELECT ${J('language')} AS language, ${F('loc_effective')} AS loc, ${J('band')} AS band FROM e
WHERE ts <= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 10 MINUTE) ORDER BY ts DESC LIMIT 5`,
    PUB_PARAMS,
  ),

  rollup: q(
    `MERGE \${ROLLUPS} T USING (
  SELECT DATE(ts) AS day, CONCAT('events:', name) AS metric, '' AS dim, CAST(COUNT(*) AS FLOAT64) AS value FROM \${EVENTS_DEDUP}
  WHERE DATE(ts) = @day AND NOT IFNULL(synthetic, FALSE) GROUP BY day, metric
  UNION ALL SELECT DATE(ts), 'dau', '', CAST(COUNT(DISTINCT visitor_id) AS FLOAT64) FROM \${EVENTS_DEDUP}
  WHERE DATE(ts) = @day AND NOT IFNULL(synthetic, FALSE) GROUP BY 1
) S ON T.day = S.day AND T.metric = S.metric AND IFNULL(T.dim, '') = IFNULL(S.dim, '')
WHEN MATCHED THEN UPDATE SET value = S.value
WHEN NOT MATCHED THEN INSERT (day, metric, dim, value) VALUES (S.day, S.metric, S.dim, S.value)`,
    { day: 'DATE' },
  ),
};

/** Which sub-queries make up each dashboard view. */
export const VIEWS: Record<string, string[]> = {
  overview: [
    'overview.daily',
    'overview.kpis',
    'overview.newret',
    'overview.sources',
    'overview.devices',
  ],
  funnel: ['funnel.steps', 'funnel.by_device'],
  retention: ['retention.cohorts'],
  checks: ['checks.fire', 'checks.expand', 'checks.feedback'],
  performance: ['performance.latency', 'performance.cache', 'performance.vitals'],
  errors: ['errors.api', 'errors.client', 'errors.daily'],
  usage: ['usage.repos', 'usage.orgs', 'usage.scores', 'usage.sizes', 'usage.languages'],
  demand: ['demand.signals'],
  cost: ['cost.daily', 'cost.names'],
  social: ['social.exp'],
  compare: [
    'compare.summary',
    'compare.by_check',
    'compare.by_category',
    'compare.by_reviewer',
    'compare.slices',
    'compare.coverage',
    'compare.unknown_bots',
    'compare.items',
  ],
  scans: ['scans.funnel', 'scans.repos', 'scans.quota', 'scans.filters'],
};
