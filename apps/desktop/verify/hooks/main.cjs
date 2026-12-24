// 動作確認のとき、メインプロセスに本体より先に読み込ませる（-r）。本体のコードは変えず、外のサービスと OS のブラウザ・ダイアログだけを差し替える
const electron = require("electron");

const { dialog, safeStorage, shell } = electron;
// eval-main の式から使う
globalThis.electron = electron;

const authkitOrigin = `https://${process.env.QURI_CLOUD_AUTHKIT_DOMAIN}`;
const realFetch = globalThis.fetch;

globalThis.fetch = (input, init) => {
  const url = String(input);
  if (!url.startsWith(`${authkitOrigin}/`)) return realFetch(input, init);
  return realFetch(`${process.env.QURI_VERIFY_FAKES_URL}/authkit${url.slice(authkitOrigin.length)}`, init);
};

// 開いた URL は、デーモンが app.evaluate で読む
globalThis.quriVerifyOpenedUrls = [];
shell.openExternal = async (url) => {
  console.error(`[opened] ${url}`);
  globalThis.quriVerifyOpenedUrls.push(url);
};

// 閉じる人がいないので、ダイアログを出す代わりにログに残す
dialog.showErrorBox = (title, content) => console.error(`[error-box] ${title}: ${content}`);

// 画面のない Linux には鍵を預ける先（キーリング）がなく、ログイン情報を保存できない。再起動のあとまで確かめられるよう、鍵を預けずに保存させる
if (process.platform === "linux") safeStorage.setUsePlainTextEncryption(true);
