# Novel Studio — GitHub連携 小説エディタ

PC・スマホのブラウザから、GitHubリポジトリ上の小説ファイルを快適に閲覧・編集・差分比較・コメント追加できるWebエディタです。サーバー不要・完全無料でGitHub Pages上に公開して使えます。

## 主な機能
- **編集モード**：文字数・選択文字数カウント、検索・置換（正規表現対応）
- **閲覧・注釈モード（スマホ向け）**：段落をタップするだけで自動引用＆コメント追加。コメント済みの段落は色付きハイライト。
- **コメントの自動管理**：本文ファイルを汚さず、裏側で自動的に `REVIEW_COMMENTS.md` へ保存。AIには「`REVIEW_COMMENTS.md` の `[open]` コメントを反映して」と伝えるだけ。ワンクリックでAI用指示プロンプトのコピーも可能。
- **2ファイル並列表示**：設定資料と本文、前話と今話などを左右（スマホは上下）に並べて閲覧・編集。
- **差分（Diff）＆履歴復元**：編集前後の差分を文字単位でハイライト表示。過去の任意コミットとの比較や復元にも対応。
- **縦書きプレビュー**：ルビ記法（`｜漢字《かんじ》` / `漢字《かんじ》`）対応の縦書き表示。PCでは左にエディタ・右に縦書きの同時表示も可能。

---

## GitHub Pagesでの公開手順（初回のみ・約3分）

### 1. エディタ用の公開リポジトリを作る
小説が入っているリポジトリは **Private（非公開）のまま** でOKです。
1. GitHubで新しい **Public** リポジトリを作成します（例：`novel-studio`）。
2. この `novel-editor` フォルダの中身（`index.html`, `styles.css`, `js/` フォルダ）をそのリポジトリにアップロード（または `git push`）します。
3. リポジトリの **Settings → Pages** を開き、Source を **Deploy from a branch**、Branch を **main / (root)** にして **Save** を押します。
4. 数十秒〜1分ほどで `https://<あなたのGitHubユーザー名>.github.io/novel-studio/` で開けるようになります。

### 2. GitHubトークン（Fine-grained PAT）を発行する
1. GitHub右上のアイコン → **Settings** → 左メニュー最下部の **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**。
2. **Repository access** で **Only select repositories** を選び、**小説が入っているリポジトリだけ**を選択します。
3. **Permissions → Repository permissions → Contents** を **Read and write** に変更します。
4. **Generate token** を押し、表示されたトークン（`github_pat_...`）をコピーします。

### 3. アプリから接続する
1. 公開したURLをPCまたはスマホのブラウザで開きます（スマホは「ホーム画面に追加」するとアプリのように使えます）。
2. 右上の **⚙（設定）** を開き、以下を入力して **接続して保存** を押します。
   - **ユーザー名 / Owner**：自分のGitHubユーザー名
   - **リポジトリ名**：小説が入っているリポジトリ名
   - **ブランチ名**：通常は `main`
   - **トークン**：手順2で発行したトークン

※ 設定はその端末のブラウザ（localStorage）にのみ保存され、GitHub API以外には一切送信されません。
