// 動作確認で使うファイルの場所
import path from "node:path";

export const desktopDir = path.resolve(import.meta.dirname, "..");
export const repositoryDir = path.resolve(desktopDir, "../..");
export const hooksDir = path.join(import.meta.dirname, "hooks");
/** 確認のたびに書くもの（アプリのデータ・ログ・スクリーンショット）。リポジトリには入れない */
export const stateDir = path.join(desktopDir, ".verify");
export const dataDir = path.join(stateDir, "data");
export const screenshotsDir = path.join(stateDir, "screenshots");
export const appLog = path.join(stateDir, "app.log");
export const daemonLog = path.join(stateDir, "daemon.log");
export const modelRequestsLog = path.join(stateDir, "model-requests.jsonl");
/** ビルドの前と起動の前に控えた、ソースのファイルの様子 */
export const builtSnapshotFile = path.join(stateDir, "built.json");
export const startedSnapshotFile = path.join(stateDir, "started.json");
/** 仮の画面の鍵。コマンドの引数に出るので、このチェックアウトの仮の画面を見分ける目印にもなる */
export const displayAuthFile = path.join(stateDir, "xauthority");
/** デーモンとアプリが一時ファイルを置くフォルダのパスを書いておくファイル。起動の途中で落ちても消せるようにする */
export const temporaryDirFile = path.join(stateDir, "temporary-dir");
/** 動いているデーモンの受け口（UNIX ソケット）のパスを書いておくファイル */
export const sessionFile = path.join(stateDir, "session.json");
