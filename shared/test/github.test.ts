import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  computeDrift,
  extractGhRefs,
  extractUnityRefs,
  filterTreeEntries,
  isAllowedPrExportPath,
  isUnityNoisePath,
  isValidBranch,
  isValidRepo,
  isValidRepoPath,
  lineDiff,
  prBranchName,
  resolveUnityPath,
  unityImageMime,
} from '../github.ts'

test('github validators: repo, branch, path, PR export path', () => {
  assert.equal(isValidRepo('team-a/my.game_01'), true)
  assert.equal(isValidRepo('evil.com/a/b'), false)
  assert.equal(isValidRepo('onlyowner'), false)
  assert.equal(isValidRepo('team/repo?x=1'), false)

  assert.equal(isValidBranch('main'), true)
  assert.equal(isValidBranch('bedrock/balance-xp-1234'), true)
  assert.equal(isValidBranch('bad..branch'), false)
  assert.equal(isValidBranch('branch with space'), false)
  assert.equal(isValidBranch('-leading-dash'), false)

  assert.equal(isValidRepoPath('Assets/_Project/Scripts/VanController.cs'), true)
  assert.equal(isValidRepoPath('../secret.txt'), false)
  assert.equal(isValidRepoPath('/abs/path.cs'), false)
  assert.equal(isValidRepoPath('Assets/..\\escape.cs'), false)

  assert.equal(isAllowedPrExportPath('Assets/Data/xp_curve.json'), true)
  assert.equal(isAllowedPrExportPath('Assets/Data/loot.csv'), true)
  assert.equal(isAllowedPrExportPath('Assets/Data/notes.txt'), true)
  assert.equal(isAllowedPrExportPath('Assets/Scripts/Hack.cs'), false)
  assert.equal(isAllowedPrExportPath('../escape.json'), false)

  assert.equal(unityImageMime('Assets/UI/logo.PNG'), 'image/png')
  assert.equal(unityImageMime('Assets/UI/photo.jpg'), 'image/jpeg')
  assert.equal(unityImageMime('Assets/UI/photo.jpeg'), 'image/jpeg')
  assert.equal(unityImageMime('Assets/UI/favicon.ico'), 'image/x-icon')
  assert.equal(unityImageMime('Assets/UI/badge.svg'), 'image/svg+xml')
  assert.equal(unityImageMime('Assets/Scripts/Van.cs'), undefined)
})

test('tree filtering drops Unity noise (*.meta, Library/, Temp/, obj/, .git/)', () => {
  assert.equal(isUnityNoisePath('Assets/Scripts/Player.cs.meta'), true)
  assert.equal(isUnityNoisePath('Library/ScriptAssemblies/Assembly-CSharp.dll'), true)
  assert.equal(isUnityNoisePath('Temp/obj/foo'), true)
  assert.equal(isUnityNoisePath('Assets/_Project/VanController.cs'), false)

  const filtered = filterTreeEntries([
    { path: 'Assets/_Project/VanController.cs', type: 'blob', sha: '111', size: 1200 },
    { path: 'Assets/_Project/VanController.cs.meta', type: 'blob', sha: '222', size: 100 },
    { path: 'Assets/_Project', type: 'tree', sha: '333' },
    { path: 'Library/ArtifactDB', type: 'blob', sha: '444', size: 9000 },
    { path: 'Assets/_Project/Audio/Engine.wav', type: 'blob', sha: '555', size: 42000 },
  ])
  assert.deepEqual(
    filtered.map((e) => e.path),
    ['Assets/_Project/VanController.cs', 'Assets/_Project/Audio/Engine.wav'],
  )
})

test('extractUnityRefs & resolveUnityPath: exact, assetsRoot, unique basename, ambiguous, missing', () => {
  const md = [
    '# Van',
    'Скрипт [[unity:VanController.cs#L12|Контроллер]] и [[unity:Assets/_Project/Audio/Engine.wav]].',
    'Также упоминается `Assets/_Project/Prefabs/Van.prefab` и `LootTable.asset`.',
    '```cs',
    '// fenced code must be ignored: [[unity:Fake.cs]] `Ignored.cs`',
    '```',
  ].join('\n')

  const refs = extractUnityRefs(md)
  assert.deepEqual(
    refs.map((r) => [r.query, r.explicit]),
    [
      ['VanController.cs', true],
      ['Assets/_Project/Audio/Engine.wav', true],
      ['Assets/_Project/Prefabs/Van.prefab', false],
      ['LootTable.asset', false],
    ],
  )

  const tree = [
    { path: 'Assets/_Project/Scripts/VanController.cs', sha: 'a1' },
    { path: 'Assets/_Project/Prefabs/Van.prefab', sha: 'a2' },
    { path: 'Assets/Plugins/Helper.cs', sha: 'a3' },
    { path: 'Assets/_Project/Scripts/Helper.cs', sha: 'a4' },
    { path: 'Assets/_Project/UI/Button.prefab', sha: 'a5' },
    { path: 'Assets/_Project/HUD/Button.prefab', sha: 'a6' },
  ]

  assert.deepEqual(resolveUnityPath('Assets/_Project/Prefabs/Van.prefab', tree, 'Assets/_Project'), {
    status: 'found',
    path: 'Assets/_Project/Prefabs/Van.prefab',
    sha: 'a2',
    size: undefined,
  })
  assert.deepEqual(resolveUnityPath('Scripts/VanController.cs', tree, 'Assets/_Project'), {
    status: 'found',
    path: 'Assets/_Project/Scripts/VanController.cs',
    sha: 'a1',
    size: undefined,
  })
  assert.deepEqual(resolveUnityPath('VanController.cs', tree, 'Assets/_Project'), {
    status: 'found',
    path: 'Assets/_Project/Scripts/VanController.cs',
    sha: 'a1',
    size: undefined,
  })
  // Prefers single match inside assetsRoot over duplicate outside assetsRoot
  assert.deepEqual(resolveUnityPath('Helper.cs', tree, 'Assets/_Project'), {
    status: 'found',
    path: 'Assets/_Project/Scripts/Helper.cs',
    sha: 'a4',
    size: undefined,
  })
  // Ambiguous when multiple matches live inside assetsRoot
  const amb = resolveUnityPath('Button.prefab', tree, 'Assets/_Project')
  assert.equal(amb.status, 'ambiguous')
  if (amb.status === 'ambiguous') assert.equal(amb.matches.length, 2)

  assert.deepEqual(resolveUnityPath('Missing.cs', tree, 'Assets/_Project'), { status: 'missing' })
})

test('extractGhRefs parses full URLs and gh#/PR# tokens while skipping fenced code', () => {
  const md = [
    'See https://github.com/team/game/issues/42 and https://github.com/team/game/pull/15.',
    'Commit https://github.com/team/game/commit/abcdef1234567 plus gh#99 and PR#15.',
    '```md',
    'gh#999 https://github.com/team/game/issues/888',
    '```',
  ].join('\n')
  const refs = extractGhRefs(md, 'team/game')
  assert.deepEqual(
    refs.map((r) => `${r.repo}:${r.kind}:${r.id}`),
    ['team/game:issue:42', 'team/game:pr:15', 'team/game:commit:abcdef1234567', 'team/game:issue:99'],
  )
})

test('computeDrift compares commit dates against note baseline and sorts newest first', () => {
  const baseline = Date.parse('2026-06-01T10:00:00Z')
  const drift = computeDrift(
    {
      'Assets/Old.cs': { sha: '111', date: '2026-05-20T10:00:00Z', message: 'old', author: 'A', url: 'https://github.com/t/g/commit/111' },
      'Assets/New1.cs': { sha: '222', date: '2026-06-02T10:00:00Z', message: 'feat 1', author: 'A', url: 'https://github.com/t/g/commit/222' },
      'Assets/New2.cs': { sha: '333', date: '2026-06-05T10:00:00Z', message: 'feat 2', author: 'B', url: 'https://github.com/t/g/commit/333' },
      'Assets/Null.cs': null,
    },
    baseline,
  )
  assert.deepEqual(
    drift.map((d) => d.path),
    ['Assets/New2.cs', 'Assets/New1.cs'],
  )
  assert.deepEqual(computeDrift({ 'Assets/New1.cs': drift[1].commit }, 0), [])
})

test('lineDiff and prBranchName produce clean diff lines and valid branch names', () => {
  assert.deepEqual(
    lineDiff(null, 'a\nb').map((l) => [l.kind, l.text]),
    [
      ['add', 'a'],
      ['add', 'b'],
    ],
  )
  const diff = lineDiff('{\n  "k": 1\n}', '{\n  "k": 2\n}')
  assert.ok(diff.some((l) => l.kind === 'del' && l.text.includes('"k": 1')))
  assert.ok(diff.some((l) => l.kind === 'add' && l.text.includes('"k": 2')))

  const br = prBranchName('Assets/Data/XP Curve (v2).json', new Date('2026-06-01T12:34:00Z'))
  assert.equal(isValidBranch(br), true)
  assert.match(br, /^balance\/xp-curve-v2-20260601$/)
})
