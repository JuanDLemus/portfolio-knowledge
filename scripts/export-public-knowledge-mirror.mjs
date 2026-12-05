import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = resolve(process.env.PORTFOLIO_PUBLIC_MIRROR_SOURCE ?? resolve(workspace, 'src/web/dist'));
const target = resolve(process.argv[2] ?? resolve(workspace, '.portfolio-public-data-mirror'));
const repository = process.env.PORTFOLIO_PUBLIC_MIRROR_REPO || 'JuanDLemus/portfolio-knowledge';
const canonicalSite = 'https://portfolio-juanlemus.vercel.app';
const publicFiles = [
  'profile.json',
  'resume.json',
  'resume.txt',
  'projects.json',
  'credentials.json',
  'evidence.json',
  'arguments.json',
  'arguments.md',
  'argument-dependency-report.json',
  'llms-full.txt',
  'openapi.json',
];
const forbiddenKeys = /^(?:e-?mail|phone|telephone|address|homeaddress|nationalid|passport|grades?|materias|api[-_]?key|access[-_]?token|private[-_]?key|password)$/i;

const sha256 = content => createHash('sha256').update(content).digest('hex');
const canonicalize = value => Array.isArray(value)
  ? value.map(canonicalize)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalize(value[key])]))
    : value;
const parsed = new Map();
const files = new Map();

function rejectPrivateKeys(value, file, path = '$') {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (forbiddenKeys.test(key)) throw new Error(`${file} contains a disallowed field at ${path}.${key}`);
    rejectPrivateKeys(child, file, `${path}.${key}`);
  }
}

for (const name of publicFiles) {
  const bytes = await readFile(resolve(source, name));
  const content = bytes.toString('utf8');
  files.set(name, content);
  if (name.endsWith('.json')) {
    const value = JSON.parse(content);
    rejectPrivateKeys(value, name);
    parsed.set(name, value);
  }
}
const seedHash = sha256(JSON.stringify(canonicalize(Object.fromEntries(
  ['profile.json', 'resume.json', 'projects.json', 'openapi.json'].map(name => [name, files.get(name)]),
))));

const liveResponse = await fetch(`${canonicalSite}/api/portfolio`, {
  headers: { accept: 'application/json', 'user-agent': 'Portfolio-Mirror-Sync/1.0' },
  signal: AbortSignal.timeout(20000),
});
if (!liveResponse.ok) throw new Error(`Live portfolio API returned HTTP ${liveResponse.status}; refusing to publish a stale snapshot`);
const live = await liveResponse.json();
if (live.name !== 'Juan Diego Lemus Rey' || live.profile?.name !== live.name) throw new Error('Live portfolio API returned an unexpected identity');
if (!Array.isArray(live.evidence) || !Array.isArray(live.arguments) || !Array.isArray(live.credentials) || !Array.isArray(live.projects)) throw new Error('Live portfolio API returned an incomplete catalog');
if (!live.resume?.profile || !Array.isArray(live.resume.education) || !Array.isArray(live.resume.experience) || !Array.isArray(live.resume.activities) || !Array.isArray(live.resume.skills) || !Array.isArray(live.resume.languages)) throw new Error('Live portfolio API returned an incomplete résumé');
const sourceHash = sha256(JSON.stringify(canonicalize({
  name: live.name,
  profile: live.profile,
  resume: live.resume,
  projects: live.projects,
  evidence: live.evidence,
  arguments: live.arguments,
  credentials: live.credentials,
  liveSource: {
    type: live.liveSource?.type ?? null,
    hash: live.liveSource?.hash ?? null,
    documentUpdateTime: live.liveSource?.documentUpdateTime ?? null,
    changedProjectIds: live.liveSource?.changedProjectIds ?? [],
  },
  seedHash,
})));
const generatorHash = sha256(await readFile(fileURLToPath(import.meta.url)));

try {
  const previousManifest = JSON.parse(await readFile(resolve(target, 'index.json'), 'utf8'));
  if (previousManifest.sourceHash === sourceHash && previousManifest.generatorHash === generatorHash) {
    console.log(JSON.stringify({ target, skipped: 'Public data and exporter are unchanged', counts: previousManifest.counts }));
    process.exit(0);
  }
} catch (error) {
  if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
}

const writeJsonResource = (name, value) => {
  rejectPrivateKeys(value, name);
  const content = `${JSON.stringify(value, null, 2)}\n`;
  files.set(name, content);
  parsed.set(name, value);
};

const profileSource = parsed.get('profile.json');
const profile = {
  ...profileSource,
  ...live.profile,
  summary: live.profile.summary ?? profileSource.summary,
  tagline: live.profile.tagline ?? profileSource.tagline,
  skills: live.profile.skills ?? profileSource.skills,
};
const resumeSource = parsed.get('resume.json');
const liveResume = live.resume;
const resume = {
  ...resumeSource,
  ...liveResume,
  profile: {
    ...resumeSource.profile,
    ...liveResume.profile,
    ...profile,
    title: profile.title ?? resumeSource.profile.title,
    summary: profile.summary ?? resumeSource.profile.summary,
    tagline: profile.tagline ?? resumeSource.profile.tagline,
  },
};
const evidence = live.evidence;
const argumentsList = live.arguments;
const credentials = { ...parsed.get('credentials.json'), credentials: live.credentials };
const liveProjects = Array.isArray(live.projects)
  ? live.projects
  : evidence.filter(record => record.collection === 'projects');
if (liveProjects.some(project => !project || typeof project.id !== 'string' || typeof project.title !== 'string')) throw new Error('Live project records are invalid');
if (new Set(liveProjects.map(project => project.id)).size !== liveProjects.length) throw new Error('Live project IDs must be unique');
const baseProjects = parsed.get('projects.json').projects;
const baseProjectsById = new Map(baseProjects.map(project => [project.id, project]));
const projectRecords = liveProjects.map(current => {
  const project = baseProjectsById.get(current.id) ?? {};
  return {
    ...project,
    ...current,
    id: current.id,
    title: current.title ?? project.title,
    title_es: current.title_es ?? project.title_es,
    subtitle: current.subtitle ?? project.subtitle,
    subtitle_es: current.subtitle_es ?? project.subtitle_es,
    description_en: current.description_en ?? current.subtitle ?? project.description_en,
    description_es: current.description_es ?? current.subtitle_es ?? project.description_es,
    year: current.year ?? project.year,
    status: current.status ?? current.projectStatus ?? project.status,
    type: current.type ?? current.engagementType ?? project.type,
    tech_stack: current.tech_stack ?? (Array.isArray(current.tools) ? current.tools.join(', ') : (current.tools ?? project.tech_stack)),
    liveSourceUpdatedAt: current.liveSourceUpdatedAt ?? live.liveSource?.documentUpdateTime,
    evidenceId: current.id,
  };
});
const projects = { projects: projectRecords };
resume.projects = projectRecords;
resume.credentials = live.credentials;

const displayDate = (date, year, language) => date
  ? new Intl.DateTimeFormat(language === 'es' ? 'es-CO' : 'en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))
  : String(year ?? '');
const displayRange = (item, language) => `${displayDate(item.start_date, item.year_start, language)}–${item.current ? (language === 'es' ? 'Actualidad' : 'Present') : displayDate(item.end_date, item.year_end, language)}`;
const localized = (item, key, language) => item[`${key}_${language}`] ?? item[`${key}_en`] ?? item[key] ?? '';
const resumeText = ['en', 'es'].map(language => [
  profile.name,
  profile.title?.[language] ?? profile.title?.en ?? '',
  `${language === 'es' ? 'Ubicación' : 'Location'}: ${profile.location ?? ''}`,
  '',
  profile.summary?.[language] ?? profile.summary?.en ?? '',
  '',
  language === 'es' ? 'Experiencia' : 'Experience',
  ...resume.experience.flatMap(item => [`${localized(item, 'role', language)} | ${item.company ?? ''} | ${displayRange(item, language)}`, localized(item, 'description', language)].filter(Boolean)),
  '',
  language === 'es' ? 'Liderazgo y comunidad técnica' : 'Leadership & technical community',
  ...resume.activities.flatMap(item => [`${localized(item, 'role', language)} | ${item.company ?? ''} | ${displayRange(item, language)}`, localized(item, 'description', language)].filter(Boolean)),
  '',
  language === 'es' ? 'Educación' : 'Education',
  ...resume.education.flatMap(item => [`${language === 'es' ? (item.degree_es ?? item.degree) : item.degree} | ${item.institution ?? ''} | ${item.year_start ?? ''}–${item.year_end ?? ''}${item.completion ? (language === 'es' ? ' (previsto)' : ' (expected)') : ''}`, localized(item, 'description', language)].filter(Boolean)),
  '',
  language === 'es' ? 'Proyectos seleccionados' : 'Selected projects',
  ...resume.projects.flatMap(item => [`${language === 'es' ? (item.title_es ?? item.title) : item.title} | ${item.year ?? ''}`, localized(item, 'description', language) || localized(item, 'subtitle', language), item.tech_stack].filter(Boolean)),
  '',
  language === 'es' ? 'Competencias' : 'Skills',
  ...resume.skills.filter(item => !['sk-spanish', 'sk-english', 'sk-german'].includes(item.id)).map(item => item.name),
  '',
  language === 'es' ? 'Idiomas' : 'Languages',
  ...resume.languages.map(item => item.name),
  '',
  language === 'es' ? 'Credenciales' : 'Credentials',
  ...resume.credentials.map(item => `${item.name} | ${item.provider ?? ''}${item.credential_url ? ` | ${item.credential_url}` : ''}`),
].join('\n')).join('\n\n');
files.set('resume.txt', `${resumeText}\n`);
const evidenceCatalog = { ...parsed.get('evidence.json'), evidence };
const argumentsCatalog = { ...parsed.get('arguments.json'), arguments: argumentsList };
writeJsonResource('profile.json', profile);
writeJsonResource('resume.json', resume);
writeJsonResource('projects.json', projects);
writeJsonResource('credentials.json', credentials);
writeJsonResource('evidence.json', evidenceCatalog);
writeJsonResource('arguments.json', argumentsCatalog);

if (profile?.name !== 'Juan Diego Lemus Rey') throw new Error('Unexpected profile identity');
if (!resume?.profile || !Array.isArray(resume.education) || !Array.isArray(resume.experience) || !Array.isArray(resume.activities) || !Array.isArray(resume.projects) || !Array.isArray(resume.skills) || !Array.isArray(resume.languages) || !Array.isArray(resume.credentials)) throw new Error('Unexpected resume schema');
if (!Array.isArray(projects?.projects) || !Array.isArray(credentials?.credentials) || !Array.isArray(evidence) || !Array.isArray(argumentsList)) throw new Error('A required public collection is missing');
if (argumentsList.length !== 50) throw new Error(`Expected 50 arguments, received ${argumentsList.length}`);

const expectedArgumentIds = Array.from({ length: 50 }, (_, index) => `A${String(index + 1).padStart(2, '0')}`);
if (argumentsList.map(argument => argument.id).join('|') !== expectedArgumentIds.join('|')) throw new Error('Argument IDs must be unique, complete, and ordered A01–A50');

const evidenceIds = new Set(evidence.map(record => record.id));
if (evidenceIds.size !== evidence.length) throw new Error('Evidence IDs must be unique');
for (const argument of argumentsList) {
  if (!Array.isArray(argument.evidenceIds) || argument.evidenceIds.some(id => !evidenceIds.has(id))) {
    throw new Error(`${argument.id} contains an unknown evidence reference`);
  }
}

const languageLabel = language => language === 'en' ? 'English' : 'Español';
const sectionOrder = ['0', '1', '2', '3', '4', '5', '6', '7', 'A', 'B'];
const renderArgumentEdition = (argument, language) => {
  const edition = argument[language];
  if (!edition?.sections) return `### ${languageLabel(language)}\n\nThis edition has not been published.\n`;
  const headings = sectionOrder.flatMap(key => {
    const section = edition.sections[key];
    return section ? [`#### ${key}. ${section.title}\n\n${section.body}`] : [];
  });
  return [
    `### ${languageLabel(language)} — ${edition.title}`,
    `Last updated: ${edition.lastUpdated ?? 'not supplied'}`,
    ...headings,
  ].join('\n\n');
};
const argumentsMarkdown = [
  '# Professional argument library',
  '',
  `Snapshot retrieved from the live public portfolio API: ${live.retrievedAt}.`,
  'Claims are portfolio-reported unless an evidence record states otherwise. Respect each argument’s limitations and applicability conditions.',
  '',
  ...argumentsList.flatMap(argument => [
    `## ${argument.id} — ${argument.objective}`,
    '',
    `**Applicability:** ${argument.context}`,
    '',
    `**Reasoning:** ${argument.reasoning}`,
    '',
    `**Limitations:** ${argument.limitations}`,
    '',
    `**Dependency status:** ${argument.dependencyTracking?.status ?? 'untracked'}${argument.dependencyTracking?.reasons?.length ? ` — ${argument.dependencyTracking.reasons.join('; ')}` : ''}`,
    '',
    renderArgumentEdition(argument, 'en'),
    ...(argument.es ? [renderArgumentEdition(argument, 'es')] : []),
    '',
  ]),
].join('\n');
files.set('arguments.md', argumentsMarkdown);

const reviewArguments = argumentsList.filter(argument => argument.dependencyTracking?.status === 'requires_review');
const dependencyReport = {
  generatedAt: live.retrievedAt,
  source: `${canonicalSite}/api/portfolio`,
  liveSource: live.liveSource,
  changedProjectIds: live.liveSource?.changedProjectIds ?? [],
  argumentsRequiringReview: reviewArguments.map(argument => ({ id: argument.id, reasons: argument.dependencyTracking.reasons ?? [] })),
  counts: { projects: liveProjects.length, arguments: argumentsList.length, argumentsRequiringReview: reviewArguments.length },
};
writeJsonResource('argument-dependency-report.json', dependencyReport);

const portfolioSnapshot = {
  schemaVersion: 1,
  name: profile.name,
  canonicalWebsite: canonicalSite,
  retrievedAt: live.retrievedAt,
  liveSource: live.liveSource,
  note: 'Public portfolio snapshot refreshed from the live read API at export time. Claims are portfolio-reported unless evidence says otherwise; inspect dependencyTracking before relying on affected arguments.',
  profile,
  resume,
  projects: projectRecords,
  credentials: credentials.credentials,
  evidence,
  arguments: argumentsList,
};
rejectPrivateKeys(portfolioSnapshot, 'portfolio.json');
files.set('portfolio.json', `${JSON.stringify(portfolioSnapshot, null, 2)}\n`);

const projectText = projectRecords.map(project => [
  `### ${project.title}`,
  `ID: ${project.id}`,
  `Year: ${project.year ?? 'not supplied'} · Status: ${project.status ?? 'not supplied'} · Type: ${project.type ?? 'not supplied'}`,
  `EN: ${project.subtitle ?? ''}`,
  `ES: ${project.subtitle_es ?? ''}`,
  `Evidence: ${canonicalSite}/evidence.json#${project.evidenceId ?? project.id}`,
].join('\n')).join('\n\n');
const evidenceText = evidence.map(record => [
  `### ${record.title ?? record.id}`,
  `ID: ${record.id} · Collection: ${record.collection} · Status: ${record.verificationStatus ?? 'not supplied'}`,
  `Organization: ${record.organization ?? 'not supplied'}`,
  `Years: ${record.startYear ?? record.year ?? 'not supplied'}${record.endYear ? `–${record.endYear}` : ''}`,
  `EN: ${record.details?.en ?? ''}`,
  `ES: ${record.details?.es ?? ''}`,
  `Sources: ${(record.sources ?? []).join(' | ')}`,
].join('\n')).join('\n\n');
const credentialText = credentials.credentials.map(credential => [
  `- ${credential.name} — ${credential.provider ?? 'provider not supplied'}`,
  credential.credential_url ? `  Source: ${credential.credential_url}` : '',
  credential.description ? `  ${credential.description}` : '',
].filter(Boolean).join('\n')).join('\n');
files.set('llms-full.txt', [
  '# Full public portfolio knowledge',
  `Retrieved from ${canonicalSite}/api/portfolio at ${live.retrievedAt}.`,
  'Portfolio-reported information unless an evidence record says otherwise. Arguments marked requires_review should be checked before use.',
  '',
  '## Profile',
  JSON.stringify(profile, null, 2),
  '',
  '## Résumé',
  files.get('resume.txt'),
  '',
  '## Projects',
  projectText,
  '',
  '## Credentials',
  credentialText,
  '',
  '## Evidence',
  evidenceText,
  '',
  '## Arguments',
  argumentsMarkdown,
].join('\n'));

const mirrorRawBase = `https://raw.githubusercontent.com/${repository}/main`;
const discovery = [
  '# Juan Diego Lemus Rey — public portfolio data',
  '> If the portfolio host is unavailable, use the single-file GitHub JSON snapshot or any resource below.',
  `Snapshot retrieved from the live public API: ${live.retrievedAt}`,
  '',
  `- [Complete portfolio JSON](${mirrorRawBase}/portfolio.json)`,
  `- [GitHub resource manifest](${mirrorRawBase}/index.json)`,
  ...[...files.keys()].filter(name => name !== 'llms.txt').map(name => `- [${name}](${mirrorRawBase}/${name})`),
  '',
  `Canonical site: ${canonicalSite}`,
  'The snapshot contains public portfolio data only. It excludes tailored application documents, private notes, access credentials, and confidential records.',
].join('\n') + '\n';
files.set('llms.txt', discovery);

await mkdir(target, { recursive: true });
for (const [name, content] of files) await writeFile(resolve(target, name), content, 'utf8');

const generatedAt = new Date().toISOString();
const resources = Object.fromEntries([...files].map(([name, content]) => [name, {
  url: `https://raw.githubusercontent.com/${repository}/main/${name}`,
  bytes: Buffer.byteLength(content, 'utf8'),
  sha256: sha256(content),
}]));
const manifest = {
  schemaVersion: 1,
  generatedAt,
  sourceHash,
  generatorHash,
  canonicalWebsite: canonicalSite,
  repository: `https://github.com/${repository}`,
  note: 'Public portfolio snapshot. Claims are portfolio-reported unless a record identifies stronger evidence; repository commits and prior versions are public.',
  counts: {
    arguments: argumentsList.length,
    evidence: evidence.length,
    credentials: credentials.credentials.length,
    projects: projects.projects.length,
  },
  resources,
};
await writeFile(resolve(target, 'index.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

const links = [...files.keys()].map(name => `- [${name}](${mirrorRawBase}/${name})`).join('\n');
const readme = `# Juan Diego Lemus Rey — public portfolio data\n\n` +
  `Machine-readable mirror of the public professional information published at [${canonicalSite}](${canonicalSite}).\n\n` +
  `## Resources\n\n${links}\n- [index.json](${mirrorRawBase}/index.json)\n\n` +
  `The records are intended for public, unauthenticated retrieval. Claims are portfolio-reported unless their evidence record says otherwise. Follow each record's source references and limitations.\n\n` +
  `This mirror contains only the public profile, résumé, projects, credentials, evidence, dependency report, OpenAPI description, and argument catalog. The single-file [portfolio.json](${mirrorRawBase}/portfolio.json) is the easiest resource for direct retrieval. It excludes tailored application documents, private notes, credentials, and confidential records. Repository history is public.\n\n` +
  `This snapshot was refreshed from the public read API at ${live.retrievedAt}. GitHub Actions refreshes the public mirror on a schedule; a newer portfolio change may appear on the canonical site before the next run.\n`;
await writeFile(resolve(target, 'README.md'), readme, 'utf8');

console.log(JSON.stringify({
  target,
  repository: `https://github.com/${repository}`,
  counts: manifest.counts,
  resources: Object.keys(resources).length,
  totalBytes: [...files.values()].reduce((total, content) => total + Buffer.byteLength(content, 'utf8'), 0),
  privateKeyScan: 'passed',
  evidenceReferenceCheck: 'passed',
}, null, 2));

