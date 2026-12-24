'use strict';

const { evaluate } = require('../src/evaluate');

/**
 * evaluate() のためのモックgithubクライアントを作る。
 * paginateは呼び出された関数の参照で分岐する。
 */
function createMockGithub({ files, members, existingLabels } = {}) {
  const state = {
    labels: new Set(existingLabels || []),
    reviews: [],
    addLabelsCalls: [],
    removeLabelCalls: [],
  };

  const rest = {
    teams: {
      listMembersInOrg: async () => (members || []).map(login => ({ login })),
    },
    pulls: {
      listFiles: async () => files || [],
      listReviews: async () => state.reviews,
      createReview: async ({ event, body }) => {
        state.reviews.push({ id: state.reviews.length + 1, state: event, body, user: { type: 'Bot' } });
      },
      dismissReview: async () => {},
    },
    issues: {
      getLabel: async ({ name }) => {
        if (!state.labels.has(name)) { const e = new Error('Not Found'); e.status = 404; throw e; }
        return {};
      },
      createLabel: async ({ name }) => { state.labels.add(name); },
      listLabelsOnIssue: async () => ({ data: [...state.labels].map(name => ({ name })) }),
      addLabels: async ({ labels }) => {
        labels.forEach(l => state.labels.add(l));
        state.addLabelsCalls.push(labels);
      },
      removeLabel: async ({ name }) => {
        state.labels.delete(name);
        state.removeLabelCalls.push(name);
      },
    },
  };

  const paginate = async (fn) => {
    if (fn === rest.teams.listMembersInOrg) return rest.teams.listMembersInOrg();
    if (fn === rest.pulls.listFiles) return rest.pulls.listFiles();
    if (fn === rest.pulls.listReviews) return rest.pulls.listReviews();
    throw new Error('unexpected paginate call');
  };

  return { rest, paginate, state };
}

function createMockContext({ prNumber = 1, actor = 'user1', title = 'feat: something', baseRef = 'develop' } = {}) {
  return {
    payload: {
      pull_request: {
        number: prNumber,
        user: { login: actor },
        title,
        base: { ref: baseRef },
      },
    },
    repo: { owner: 'example-org', repo: 'example-repo' },
  };
}

function createMockCore() {
  const outputs = {};
  return {
    outputs,
    setOutput: (name, value) => { outputs[name] = value; },
    info: () => {},
    warning: () => {},
    summary: {
      addRaw: () => ({ write: async () => {} }),
    },
  };
}

describe('evaluate', () => {
  test('aiVerdictMatched が "True"（大文字小文字違い）の場合、AI経由では承認されない', async () => {
    const github = createMockGithub({
      files: [{ filename: 'app/models/user.rb', status: 'modified', additions: 1, deletions: 0 }],
      members: ['user1'],
      existingLabels: [],
    });
    const context = createMockContext();
    const core = createMockCore();

    await evaluate({
      github, context, core,
      inputs: {
        configString: '', teamSlug: 'developer', org: 'smartbank-inc', labelName: 'auto-review',
        skipActors: [], releaseBaseRef: 'main',
        aiVerdictMatched: 'True', aiVerdictCategory: 'local_refactor', aiVerdictReason: '...',
      },
    });

    expect(github.state.reviews).toHaveLength(0);
    expect(github.state.labels.has('auto-review:ai')).toBe(false);
  });

  test('eligibleVia が pr_shape の場合、aiVerdictMatched が true でも auto-review:ai ラベルは付かない', async () => {
    const github = createMockGithub({
      files: [{ filename: 'app/models/old.rb', status: 'removed', additions: 0, deletions: 10 }],
      members: ['user1'],
      existingLabels: [],
    });
    const context = createMockContext({ title: 'chore: 不要なファイルを削除' });
    const core = createMockCore();

    await evaluate({
      github, context, core,
      inputs: {
        configString: `
pr_level_low_risk_rules:
  - deletion_only
`,
        teamSlug: 'developer', org: 'smartbank-inc', labelName: 'auto-review',
        skipActors: [], releaseBaseRef: 'main',
        aiVerdictMatched: 'true', aiVerdictCategory: 'local_refactor', aiVerdictReason: '...',
      },
    });

    expect(github.state.reviews).toHaveLength(1);
    expect(github.state.reviews[0].state).toBe('APPROVE');
    expect(github.state.labels.has('auto-review')).toBe(true);
    expect(github.state.labels.has('auto-review:ai')).toBe(false);
  });

  test('eligible が false の場合、既存の auto-review:ai ラベルが除去される', async () => {
    const github = createMockGithub({
      files: [{ filename: 'app/models/user.rb', status: 'modified', additions: 5, deletions: 0 }],
      members: ['user1'],
      existingLabels: ['auto-review', 'auto-review:ai'],
    });
    const context = createMockContext();
    const core = createMockCore();

    await evaluate({
      github, context, core,
      inputs: {
        configString: '', teamSlug: 'developer', org: 'smartbank-inc', labelName: 'auto-review',
        skipActors: [], releaseBaseRef: 'main',
        aiVerdictMatched: 'false', aiVerdictCategory: '', aiVerdictReason: '',
      },
    });

    expect(github.state.labels.has('auto-review')).toBe(false);
    expect(github.state.labels.has('auto-review:ai')).toBe(false);
    expect(github.state.removeLabelCalls).toContain('auto-review:ai');
  });

  describe('outputs', () => {
    const appChange = [{ filename: 'app/models/user.rb', status: 'modified', additions: 1, deletions: 0 }];

    async function run({ files = appChange, members = ['user1'], context = {}, inputs = {} } = {}) {
      const github = createMockGithub({ files, members });
      const core = createMockCore();
      await evaluate({
        github, context: createMockContext(context), core,
        inputs: {
          configString: '', teamSlug: 'developer', org: 'smartbank-inc', labelName: 'auto-review',
          skipActors: [], releaseBaseRef: 'main',
          aiVerdictMatched: 'false', aiVerdictCategory: '', aiVerdictReason: '',
          ...inputs,
        },
      });
      return core.outputs;
    }

    test('機械判定で承認した場合、AI判定には回さない', async () => {
      const files = [{ filename: 'docs/guide.md', status: 'modified', additions: 1, deletions: 0 }];
      expect(await run({ files })).toEqual({ eligible: 'true', 'ai-candidate': 'false' });
    });

    test('高リスクパスで承認しなかった場合、AI判定に回す', async () => {
      expect(await run()).toEqual({ eligible: 'false', 'ai-candidate': 'true' });
    });

    test('AI判定で承認した場合、もう一度AI判定には回さない', async () => {
      const inputs = { aiVerdictMatched: 'true', aiVerdictCategory: 'c', aiVerdictReason: 'r' };
      expect(await run({ inputs })).toEqual({ eligible: 'true', 'ai-candidate': 'false' });
    });

    test.each([
      ['チーム外の作成者', { members: [] }],
      ['リリースブランチ向け', { context: { baseRef: 'main' } }],
      ['スキップ対象の作成者', { inputs: { skipActors: ['user1'] } }],
      ['GitHub Actions のバージョン更新だけの変更を含む', {
        files: [...appChange, {
          filename: '.github/workflows/ci.yml', status: 'modified', additions: 1, deletions: 1,
          patch: '@@ -1 +1 @@\n-      - uses: actions/checkout@v1\n+      - uses: actions/checkout@v2',
        }],
        inputs: { configString: `
high_risk_patterns:
  - ^app/
low_risk_patterns:
  - pattern: ^\\.github/workflows/
    label: GitHub Actions ワークフロー
    actions_update_excluded: true
` },
      }],
    ])('%sの場合、AI判定に回さない', async (_name, options) => {
      expect(await run(options)).toEqual({ eligible: 'false', 'ai-candidate': 'false' });
    });
  });
});
