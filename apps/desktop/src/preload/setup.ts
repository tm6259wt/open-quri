// 準備画面に公開する操作。learning-app の画面（app://quri）と、ウィンドウの中の枠（枠でも preload を読む設定）には何も公開しない
import { contextBridge, ipcRenderer } from "electron";

if (process.isMainFrame && location.protocol === "file:") {
  const bridge: DesktopBridge = {
    status: () => ipcRenderer.invoke("setup:status"),
    quriLogin: () => ipcRenderer.invoke("setup:quri-login"),
    copyQuriLoginUrl: () => ipcRenderer.invoke("setup:quri-copy-url"),
    chatgptLogin: () => ipcRenderer.invoke("setup:chatgpt-login"),
    addFolder: () => ipcRenderer.invoke("setup:add-folder"),
    removeFolder: (path) => ipcRenderer.invoke("setup:remove-folder", path),
    copyChatgptLoginUrl: () => ipcRenderer.invoke("setup:chatgpt-copy-url"),
    openApp: () => ipcRenderer.invoke("setup:open-app"),
    onQuriCode: (callback) => {
      ipcRenderer.on("setup:quri-code", (_event, code: string, url: string) => callback(code, url));
    },
    onChatgptUrl: (callback) => {
      ipcRenderer.on("setup:chatgpt-url", (_event, url: string) => callback(url));
    },
  };
  contextBridge.exposeInMainWorld("desktop", bridge);
}
