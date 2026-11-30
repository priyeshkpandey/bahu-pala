export type SensitiveCategory =
  | 'auth'
  | 'crypto'
  | 'payments'
  | 'migrations'
  | 'infra'
  | 'ci'
  | 'docker'
  | 'env';

export interface FileClass {
  isTest: boolean;
  isSource: boolean;
  isDoc: boolean;
  isLockfile: boolean;
  isGenerated: boolean; // generated, vendored, minified, snapshots (lockfiles included)
  isManifest: boolean;
  isCiConfig: boolean;
  sensitive: SensitiveCategory[];
}

const SOURCE_EXT =
  /\.(?:[cm]?[jt]sx?|py|go|java|kt|kts|scala|rs|rb|cs|php|swift|m|mm|c|cc|cpp|h|hpp|sh|bash|sql|vue|svelte|dart|ex|exs|lua|pl|r)$/i;
const DOC_EXT = /\.(?:md|mdx|rst|txt|adoc)$/i;

const LOCKFILES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  'bun.lock',
  'cargo.lock',
  'go.sum',
  'poetry.lock',
  'uv.lock',
  'pdm.lock',
  'pipfile.lock',
  'gemfile.lock',
  'composer.lock',
  'packages.lock.json',
  'gradle.lockfile',
]);
const MANIFESTS = new Set([
  'package.json',
  'cargo.toml',
  'go.mod',
  'pyproject.toml',
  'gemfile',
  'composer.json',
  'pipfile',
]);

const TEST_PATH = [
  /(^|\/)(tests?|__tests__|specs?|e2e|__mocks__)\//i,
  /\.(test|spec)\.[cm]?[jt]sx?$/i,
  /(^|\/)test_[^/]+\.py$/i,
  /_test\.(py|go|rs|rb|exs?)$/i,
  /(^|\/)[^/]*(Test|Tests|IT|Spec)\.(java|kt|scala|cs|swift|php)$/,
  /_spec\.rb$/i,
];

const GENERATED_PATH = [
  /(^|\/)(node_modules|vendor|third_party|third-party|dist|build|out|\.next|coverage|__snapshots__)\//i,
  /\.min\.(js|css)$/i,
  /\.(map|snap)$/i,
  /\.pb\.go$/i,
  /_pb2(_grpc)?\.pyi?$/i,
  /\.generated\.[a-z]+$/i,
  /(^|\/)[^/]*\.g\.dart$/i,
];

const SENSITIVE: Array<[SensitiveCategory, RegExp]> = [
  [
    'auth',
    /(^|[/._-])(auth|authn|authz|login|logout|oauth|oidc|saml|session|sessions|jwt|passport|permission|permissions|rbac|acl|sso|csrf)([/._-]|$)/i,
  ],
  [
    'crypto',
    /(^|[/._-])(crypto|cryptography|encrypt|encryption|decrypt|cipher|signing|signature|tls|ssl|cert|certs|certificate|keystore|kms)([/._-]|$)/i,
  ],
  [
    'payments',
    /(^|[/._-])(payment|payments|billing|stripe|paypal|checkout|invoice|invoices|subscription|subscriptions)([/._-]|$)/i,
  ],
  ['migrations', /(^|\/)(migrations?|db\/migrate|alembic\/versions)\//i],
  ['infra', /(\.tf$|\.tfvars$|(^|\/)(terraform|k8s|kubernetes|helm|charts|pulumi|ansible)\/)/i],
  [
    'ci',
    /(^|\/)(\.github\/workflows\/|\.gitlab-ci\.yml$|jenkinsfile$|\.circleci\/|azure-pipelines\.yml$|\.buildkite\/)/i,
  ],
  ['docker', /(^|\/)(dockerfile[^/]*|docker-compose[^/]*\.ya?ml|\.dockerignore)$/i],
  ['env', /(^|\/)\.env(\.(?!example$|sample$|template$)[^/]*)?$/i],
];

const CI_CONFIG =
  /(^|\/)(\.github\/(workflows|actions)\/|\.gitlab-ci\.yml$|jenkinsfile$|\.circleci\/|azure-pipelines\.yml$|\.buildkite\/)/i;

export function baseName(path: string): string {
  const i = path.lastIndexOf('/');
  return i === -1 ? path : path.slice(i + 1);
}

export function dirName(path: string): string {
  const i = path.lastIndexOf('/');
  return i === -1 ? '' : path.slice(0, i);
}

export function classifyFile(path: string): FileClass {
  const name = baseName(path).toLowerCase();
  const isTest = TEST_PATH.some((re) => re.test(path));
  const isLockfile = LOCKFILES.has(name);
  const isGenerated = isLockfile || GENERATED_PATH.some((re) => re.test(path));
  const isDoc = DOC_EXT.test(path);
  const isSource = SOURCE_EXT.test(path) && !isTest && !isGenerated;
  const sensitive =
    isTest || isDoc || isGenerated
      ? []
      : SENSITIVE.filter(([, re]) => re.test(path)).map(([c]) => c);
  return {
    isTest,
    isSource,
    isDoc,
    isLockfile,
    isGenerated,
    isManifest: MANIFESTS.has(name) || /^requirements[^/]*\.txt$/.test(name),
    isCiConfig: CI_CONFIG.test(path),
    sensitive,
  };
}
