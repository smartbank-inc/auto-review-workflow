# auto-review-workflow

PR の変更内容を自動評価し、低リスクな変更にはレビュー不要ラベルの付与と自動承認を行う Reusable GitHub Actions Workflow。

## 使い方

### 1. 呼び出し用ワークフローを作成

利用リポジトリに `.github/workflows/auto-review.yml` を作成します。設定は `config` input にインライン YAML で指定します（省略時はデフォルトルール）。

```yaml
name: Auto Review

on:
  pull_request:
    types: [opened, synchronize, reopened]

concurrency:
  group: auto-review-${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  evaluate:
    uses: smartbank-inc/auto-review-workflow/.github/workflows/evaluate.yml@main
    with:
      team-slug: "developer"
      config: |
        high_risk_patterns:
          - ^app/
          - ^lib/
          - ^config/
          - ^db/
          - ^Gemfile$
          - ^Gemfile\.lock$
          - ^\.github/workflows/deploy\.yml$   # デプロイ系。利用リポジトリの実際のファイル名に置き換えること
          - ^\.github/workflows/release\.yml$  # リリース系。利用リポジトリの実際のファイル名に置き換えること
        low_risk_patterns:
          - pattern: \.md$
            label: ドキュメント (Markdown)
          - pattern: ^docs/
            label: docs ディレクトリ
          - pattern: ^spec/
            label: テストコード
          - pattern: \.rbs$
            label: RBS 型定義
          - pattern: ^\.claude/
            label: エージェント設定 (.claude/)
          # 注意: high_risk_patterns にデプロイ・リリース系や、資格情報を使うworkflow
          # （PAT・GitHub App秘密鍵・APIキー等）のファイル名を個別に列挙してから
          # このパターンを有効にすること。列挙しなかった場合、それらのworkflow変更も
          # 自動承認対象になる。
          - pattern: ^\.github/workflows/
            label: GitHub Actions ワークフロー
            actions_update_excluded: true
        pr_level_low_risk_rules:
          - revert_title
          - deletion_only
          - rename_only
    secrets:
      app-id: ${{ secrets.SMARTBANK_AUTO_MERGE_BOT_APP_ID }}
      app-private-key: ${{ secrets.SMARTBANK_AUTO_MERGE_BOT_PRIVATE_KEY }}
```

### 2. GitHub App の設定

以下の権限を持つ GitHub App を作成し、secrets に登録してください:

- `Organization > Members: read`
- `Repository > Pull requests: read & write`
- `Repository > Issues: write`
- `Repository > Contents: read`

| Secret                                 | 説明              |
| -------------------------------------- | ----------------- |
| `SMARTBANK_AUTO_MERGE_BOT_APP_ID`      | GitHub App ID     |
| `SMARTBANK_AUTO_MERGE_BOT_PRIVATE_KEY` | GitHub App 秘密鍵 |

## 判定ロジック

以下のいずれかを満たす場合、レビュー不要と判定します:

1. **リリースブランチ向けPRでなく**、かつ PR 作成者が指定チームのメンバーであり、かつ
   - **PR形状ルール**（`pr_level_low_risk_rules`）のいずれかに該当する（高リスクパスより優先）
     - `revert_title`: PRタイトルが GitHub標準の `Revert "..."` 形式
     - `deletion_only`: 全変更ファイルが追加行なし（削除のみ）
     - `rename_only`: 全変更ファイルが内容変更を伴わない rename/move のみ
   - **AI判定**（`ai-verdict-matched`等）: 呼び出し元のworkflowがAgentic Workflow等で
     判定した結果を渡す。該当する場合、PR形状ルールと同様に高リスクパスより優先される
     （ただし actions update のみの変更は除く）
   - または、上記に該当せず、かつ
     - 高リスクパターンに該当するファイルが **1 つもない**
     - すべての変更ファイルが低リスクパターンの **いずれかに該当する**
     - `actions_update_excluded: true` な低リスクパターンに該当したファイルは、
       diffが GitHub Actions のバージョン参照（`uses:`）行の変更のみの場合、
       低リスク扱いから除外される（サプライチェーンリスクのため）

**新設**: develop→main のようなリリースブランチへのPRは、`release-base-ref`
（デフォルト `main`）に一致する場合、上記のどの条件にも関わらず対象外になります。

## Inputs

| Input         | デフォルト                                                | 説明                                        |
| ------------- | --------------------------------------------------------- | ------------------------------------------- |
| `config`      | `""`                                                      | YAML文字列で設定を指定（未指定時はデフォルト） |
| `team-slug`   | `developer`                                               | チェック対象の GitHub Team                  |
| `org`         | `smartbank-inc`                                           | GitHub Organization 名                      |
| `label-name`  | `auto-review`                                             | 付与するラベル名                            |
| `skip-actors` | `dependabot[bot],renovate[bot],devin-ai-integration[bot]` | スキップする actor（カンマ区切り）          |
| `release-base-ref` | `main`                                                     | このブランチ向けのPRを自動承認対象外にする（空文字列で無効化） |
| `ai-verdict-matched`  | `false`                                                    | AI判定で該当したか（呼び出し元workflowが渡す） |
| `ai-verdict-category` | `""`                                                       | AI判定で該当したカテゴリ名 |
| `ai-verdict-reason`   | `""`                                                       | AI判定の理由 |

## Outputs

| Output         | 説明                                        |
| -------------- | ------------------------------------------- |
| `eligible`     | 自動承認の対象と判定したか（`true` / `false`） |
| `ai-candidate` | 自動承認の対象外だが、AI判定が該当すれば承認に変わり得るか（`true` / `false`） |

`ai-candidate` を使うと、機械的な判定で承認されなかった PR だけを AI判定に回せます。
PR 作成者がチーム外・スキップ対象の場合、リリースブランチ向けの場合、GitHub Actions のバージョン更新だけの
変更を含む場合は、AI判定が該当しても承認しないため `false` になります。
ドラフトかどうかは見ないため、必要なら呼び出し元で条件に加えてください。

```yaml
jobs:
  mechanical:
    uses: smartbank-inc/auto-review-workflow/.github/workflows/evaluate.yml@main
    # ...
  ai:
    needs: mechanical
    if: needs.mechanical.outputs.ai-candidate == 'true'
    # AI で判定し、該当したら ai-verdict-* を渡して evaluate.yml をもう一度呼び出す
```

## デフォルトルール

`config` を指定しない場合、以下のプリセットで動作します:

**高リスク:** `app/`, `lib/`, `src/`, `config/`, `db/`, `.github/`, `Gemfile`, `Gemfile.lock`

**低リスク:** `*.md`, `docs/`, `spec/`, `test/`, `*.rbs`

## 開発

```bash
npm install   # 依存パッケージのインストール
npm test      # テスト実行（vitest）
```
