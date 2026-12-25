// モジュールにせず、そのままスクリプトとして読み込むため import を使わず window.desktop だけを使う
const bridge = window.desktop;

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`#${id} がありません`);
  return found as T;
}

function quriStatusText(signedIn: boolean, loginUnreadable: boolean): string {
  if (signedIn) return "ログイン済み";
  if (loginUnreadable) {
    return "保存したログイン情報を読めませんでした（mac でキーチェーンの使用が許可されなかったなど）。もう一度ログインしてください。";
  }
  return "ログインしていません";
}

function renderFolders(folders: string[]): void {
  const items = folders.map((folder) => {
    const item = document.createElement("li");
    const name = document.createElement("span");
    name.className = "url";
    name.textContent = folder;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "外す";
    remove.addEventListener("click", () => void run(remove, () => bridge.removeFolder(folder)));
    item.append(name, remove);
    return item;
  });
  element("folders").replaceChildren(...items);
}

async function refresh(): Promise<void> {
  element("retry").hidden = true;
  let status: SetupStatus;
  try {
    status = await bridge.status();
  } catch (error) {
    // 状態がわからないとどのボタンも出せないので、確かめ直すボタンを出す
    showError(error);
    element("retry").hidden = false;
    return;
  }
  const { quriSignedIn, quriLoginUnreadable, chatgpt, folders } = status;
  renderFolders(folders);
  element("quri-status").textContent = quriStatusText(quriSignedIn, quriLoginUnreadable);
  element("quri-login").hidden = quriSignedIn;
  element("chatgpt-status").textContent = chatgpt.signed_in
    ? `接続済み（モデル ${chatgpt.model}）`
    : "接続していません";
  element("chatgpt-login").hidden = chatgpt.signed_in;
  element<HTMLButtonElement>("open-app").disabled = !(quriSignedIn && chatgpt.signed_in);
}

function showError(error: unknown): void {
  element("error").textContent = (error as Error).message.replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    "",
  );
}

async function run(button: HTMLButtonElement, action: () => Promise<void>): Promise<void> {
  button.disabled = true;
  element("error").textContent = "";
  try {
    await action();
  } catch (error) {
    showError(error);
  } finally {
    button.disabled = false;
    await refresh();
  }
}

// 待つ間もボタンを押せるままにし、押し直したらやり直す。画面を戻すのは最後に始めたログインが終わったときだけ
let quriLoginRun = 0;
async function quriLogin(): Promise<void> {
  const current = ++quriLoginRun;
  element("error").textContent = "";
  try {
    await bridge.quriLogin();
  } catch (error) {
    if (current === quriLoginRun) showError(error);
  } finally {
    if (current === quriLoginRun) {
      element("quri-code").hidden = true;
      element("quri-url-row").hidden = true;
      await refresh();
    }
  }
}

bridge.onQuriCode((code, url) => {
  element("quri-code").hidden = false;
  element("quri-url-row").hidden = false;
  element("quri-code").textContent = `ブラウザに表示されたコードが ${code} であることを確かめて、承認してください。`;
  element("quri-url").textContent = url;
});

// Quri と同じく、待つ間もボタンを押せるままにし、押し直したらやり直す（前のサインインはバックエンドが止める）
let chatgptLoginRun = 0;
async function chatgptLogin(): Promise<void> {
  const current = ++chatgptLoginRun;
  element("error").textContent = "";
  element("chatgpt-url-row").hidden = true;
  try {
    await bridge.chatgptLogin();
  } catch (error) {
    if (current === chatgptLoginRun) showError(error);
  } finally {
    if (current === chatgptLoginRun) {
      element("chatgpt-retry").hidden = true;
      element("chatgpt-url-row").hidden = true;
      await refresh();
    }
  }
}

bridge.onChatgptUrl((url) => {
  element("chatgpt-retry").hidden = false;
  element("chatgpt-url-row").hidden = false;
  element("chatgpt-url").textContent = url;
});

function copyButton(id: string, copy: () => Promise<void>): void {
  element(id).addEventListener("click", () => {
    void copy().then(() => {
      const button = element(id);
      button.classList.add("copied");
      setTimeout(() => button.classList.remove("copied"), 1200);
    });
  });
}

element("quri-login").addEventListener("click", () => void quriLogin());
copyButton("quri-copy", () => bridge.copyQuriLoginUrl());
element("chatgpt-login").addEventListener("click", () => void chatgptLogin());
copyButton("chatgpt-copy", () => bridge.copyChatgptLoginUrl());
const addFolder = element<HTMLButtonElement>("add-folder");
addFolder.addEventListener("click", () => void run(addFolder, () => bridge.addFolder()));
element("open-app").addEventListener("click", () => void bridge.openApp());

element("retry").addEventListener("click", () => {
  element("error").textContent = "";
  void refresh();
});

void refresh();
