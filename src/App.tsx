import { useEffect, useState, useRef } from "react";
import { readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { homeDir, join } from "@tauri-apps/api/path";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { signIn } from "@choochmeque/tauri-plugin-google-auth-api";



type Entry = {
  id: number;
  text: string;
  createdAt: string;
};

const STORAGE_FILE_NAME = "entries.json";

async function getStoragePath() {
  const dir = await homeDir(); // C:\Users\Eriko
  return await join(dir, STORAGE_FILE_NAME);
}

// Quick Diary用カレンダーIDを取得・作成する関数
async function getOrCreateDiaryCalendarId(accessToken: string): Promise<string> {
  // 1. 既に保存済みならそれを使う
  const saved = localStorage.getItem("diary_calendar_id");
  if (saved) return saved;

  // 2. カレンダー一覧取得
  const listRes = await fetch("https://www.googleapis.com/calendar/v3/users/me/calendarList", {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  const list = await listRes.json();
  const found = list.items && list.items.find((cal: any) => cal.summary === "Quick Diary");
  if (found) {
    localStorage.setItem("diary_calendar_id", found.id);
    return found.id;
  }

  // 3. なければ新規作成
  const createRes = await fetch("https://www.googleapis.com/calendar/v3/calendars", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ summary: "Quick Diary" })
  });
  const created = await createRes.json();
  localStorage.setItem("diary_calendar_id", created.id);
  return created.id;
}

// Googleカレンダーに日記を追加する関数（calendarId指定対応）
async function addDiaryToGoogleCalendar(text: string, date: Date, accessToken: string, calendarId: string) {
  // summaryは冒頭30文字のみ、全文はdescriptionに
  const summary = text.slice(0, 30);
  const description = text + "\n\nQuick Diaryから自動追加";
  const iso = date.toISOString();
  const event = {
    summary,
    start: { dateTime: iso },
    end: { dateTime: iso },
    description,
  };
  const response = await fetch(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(event),
  });

  // レスポンス詳細を出力
  const responseBody = await response.json().catch(() => ({}));
  console.log("Google Calendar API response:", response.status, responseBody);

  if (!response.ok) {
    throw new Error("Googleカレンダーへの追加に失敗しました");
  }
}

// ---------- メインの日記アプリのUI ----------
function MainDiary() {
  const [text, setText] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // フロートボタンから開かれたらウィンドウアクティブ時に自動フォーカス
  useEffect(() => {
    let shouldFocus = false;
    if (localStorage.getItem("focus_diary_textarea")) {
      localStorage.removeItem("focus_diary_textarea");
      shouldFocus = true;
    }
    let retryCount = 0;
    const tryFocus = () => {
      if (shouldFocus && textareaRef.current) {
        textareaRef.current.focus();
        // さらに遅延して再度フォーカス（OSのタイミング差対策）
        setTimeout(() => {
          textareaRef.current && textareaRef.current.focus();
        }, 100);
        // 3回までリトライ
        if (retryCount < 2) {
          retryCount++;
          setTimeout(tryFocus, 100);
        } else {
          shouldFocus = false;
        }
      }
    };
    const handleFocus = () => {
      if (shouldFocus) {
        tryFocus();
      }
    };
    window.addEventListener("focus", handleFocus);
    // すでにアクティブなら即フォーカス
    if (shouldFocus && document.hasFocus()) {
      tryFocus();
    }
    return () => {
      window.removeEventListener("focus", handleFocus);
    };
  }, []);

  async function handleGoogleLogin() {
    try {
      // localStorageから設定値を取得
      const syncEnabled = localStorage.getItem("google_sync_enabled") === "1";
      const clientId = localStorage.getItem("google_client_id") || "";
      const clientSecret = localStorage.getItem("google_client_secret") || "";
      if (!syncEnabled) {
        alert("Googleカレンダー同期が無効です。設定から有効にしてください。");
        return;
      }
      if (!clientId || !clientSecret) {
        alert("Google認証情報が設定されていません。設定画面で入力してください。");
        return;
      }
      const result = await signIn({
        clientId,
        clientSecret,
        scopes: ["https://www.googleapis.com/auth/calendar"],
      });
      console.log("Google login result:", result);
      // ここでlocalStorageに保存
      localStorage.setItem("google_auth", JSON.stringify(result));
    } catch (e) {
      console.error("Google login error:", e);
    }
  }



  // 起動時に entries.json を読み込む
  useEffect(() => {
    (async () => {
      try {
        const filePath = await getStoragePath();
        const contents = await readTextFile(filePath);
        const parsed = JSON.parse(contents) as Entry[];
        setEntries(parsed);
      } catch (e) {
        console.log("No existing diary file yet:", e);
      }
    })();
  }, []);

  // 保存共通処理
  const saveEntries = async (next: Entry[]) => {
    try {
      const filePath = await getStoragePath();
      const json = JSON.stringify(next, null, 2);
      await writeTextFile(filePath, json);
      console.log("Saved entries:", next.length);
    } catch (e) {
      console.error("Failed to save entries:", e);
    }
  };

  const handleSubmit = async () => {
    if (!text.trim()) return;

    const newEntry: Entry = {
      id: Date.now(),
      text: text.trim(),
      createdAt: new Date().toLocaleString(),
    };

    const next = [newEntry, ...entries];
    setEntries(next);
    setText("");

    await saveEntries(next);

    // localStorageからgoogle_authオブジェクトをパースしてaccessTokenを取得し、ログ出力
    const authRaw = localStorage.getItem("google_auth");
    console.log("google_auth raw:", authRaw);
    let accessToken = null;
    if (authRaw) {
      try {
        const auth = JSON.parse(authRaw);
        accessToken = auth.accessToken;
        console.log("Parsed accessToken:", accessToken);
      } catch (e) {
        console.error("Failed to parse google_auth:", e);
      }
    }
    if (accessToken) {
      try {
        // Quick Diary用カレンダーIDを取得・作成
        const calendarId = await getOrCreateDiaryCalendarId(accessToken);
        await addDiaryToGoogleCalendar(newEntry.text, new Date(), accessToken, calendarId);
      } catch (e) {
        console.error(e);
      }
    } else {
      console.warn("No accessToken found, skipping Google Calendar sync");
    }
  };

  const handleKeyDown: React.KeyboardEventHandler<HTMLTextAreaElement> = (
    e,
  ) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      handleSubmit();
    }
  };


  // 設定ダイアログ用state
  const [showSettings, setShowSettings] = useState(false);
  const [clientId, setClientId] = useState(() => localStorage.getItem("google_client_id") || "");
  const [clientSecret, setClientSecret] = useState(() => localStorage.getItem("google_client_secret") || "");

  // 設定保存
  const saveSettings = () => {
    localStorage.setItem("google_client_id", clientId);
    localStorage.setItem("google_client_secret", clientSecret);
    setShowSettings(false);
  };

  return (
    <div
      style={{
        minHeight: "100vh",
        padding: "16px",
        backgroundColor: "#020617",
        color: "white",
        fontFamily: "system-ui, sans-serif",
        position: "relative"
      }}
    >
      {/* 右上に設定アイコン */}
      <div style={{ position: "absolute", top: 16, right: 16, zIndex: 10 }}>
        <button
          onClick={() => setShowSettings(true)}
          style={{ background: "none", border: "none", cursor: "pointer", padding: 2, fontSize: 18, lineHeight: 1 }}
          aria-label="設定"
        >
          <span role="img" aria-label="設定">⚙️</span>
        </button>
      </div>

      {/* 設定ダイアログ */}
      {showSettings && (
        <div style={{ position: "fixed", top: 0, left: 0, width: "100vw", height: "100vh", background: "rgba(0,0,0,0.4)", zIndex: 100 }}>
          <div style={{ background: "#18181b", color: "white", borderRadius: 12, padding: 24, width: 340, maxWidth: "90vw", margin: "60px auto", boxShadow: "0 4px 24px #0008" }}>
            <h2 style={{ fontSize: 20, marginBottom: 16 }}>設定</h2>
            <div style={{ marginBottom: 16 }}>
              <div style={{ marginBottom: 8 }}>
                <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener noreferrer" style={{ color: "#4f46e5", textDecoration: "underline" }}>Google Cloud Consoleで認証情報を取得</a>
              </div>
              <div style={{ marginBottom: 12 }}>
                <h3 style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>手順</h3>
                <ol style={{ fontSize: 13, background: "#23232b", borderRadius: 8, padding: 12, paddingLeft: 32, color: "#e0e0e0" }}>
                  <li>Googleアカウントでログインし、任意の名前でプロジェクトを作成</li>
                  <li>「APIとサービス」→「認証情報」→「認証情報を作成」→「OAuthクライアントID」を選択</li>
                  <li>「デスクトップアプリ」を選び、任意の名前で作成</li>
                  <li>作成後に表示される「クライアントID」「クライアントシークレット」を下の欄にコピペ</li>
                  <li>「テストユーザー」に自分のGoogleアカウントを追加</li>
                </ol>
              </div>
              <div style={{ marginBottom: 8 }}>
                <label style={{ fontSize: 13 }}>クライアントID</label><br />
                <input type="text" value={clientId} onChange={e => setClientId(e.target.value)} style={{ width: "100%", padding: 6, borderRadius: 6, border: "1px solid #333", background: "#222", color: "white" }} />
              </div>
              <div>
                <label style={{ fontSize: 13 }}>クライアントシークレット</label><br />
                <input type="text" value={clientSecret} onChange={e => setClientSecret(e.target.value)} style={{ width: "100%", padding: 6, borderRadius: 6, border: "1px solid #333", background: "#222", color: "white" }} />
              </div>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button onClick={() => setShowSettings(false)} style={{ padding: "6px 16px", borderRadius: 8, border: "none", background: "#333", color: "white", cursor: "pointer" }}>キャンセル</button>
              <button onClick={saveSettings} style={{ padding: "6px 16px", borderRadius: 8, border: "none", background: "#4f46e5", color: "white", fontWeight: 600, cursor: "pointer" }}>保存</button>
            </div>
          </div>
        </div>
      )}

      <h1 style={{ fontSize: 24, fontWeight: 600, marginBottom: 12 }}>
        Quick Diary
      </h1>

      <p style={{ fontSize: 12, opacity: 0.7, marginBottom: 8 }}>
        一言日記を書いて Ctrl+Enter で保存
      </p>

      <textarea
        ref={textareaRef}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder="今日はこんなことがあった…"
        style={{
          width: "100%",
          minHeight: 80,
          padding: 12,
          borderRadius: 8,
          border: "1px solid #1f2937",
          backgroundColor: "#020617",
          color: "white",
          resize: "vertical",
          marginBottom: 8,
          boxSizing: "border-box",
        }}
      />

      <div style={{ display: "flex", gap: 12, marginBottom: 16, justifyContent: "flex-end" }}>
        <button
          onClick={handleSubmit}
          style={{
            padding: "6px 16px",
            borderRadius: 999,
            border: "none",
            backgroundColor: "#4f46e5",
            color: "white",
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          保存
        </button>
      </div>

      <div style={{ fontSize: 12, opacity: 0.7, marginBottom: 8 }}>
        最近書いた日記
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {entries.slice(0, 20).map((e) => (
          <div
            key={e.id}
            style={{
              padding: 12,
              borderRadius: 8,
              backgroundColor: "#020617",
              border: "1px solid #1f2937",
            }}
          >
            <div
              style={{
                fontSize: 11,
                opacity: 0.6,
                marginBottom: 4,
              }}
            >
              {e.createdAt}
            </div>
            <div style={{ whiteSpace: "pre-wrap", fontSize: 14, wordBreak: "break-all" }}>{e.text}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------- フローティングボタン用のUI ----------
function FloatButton() {
  const win = getCurrentWindow();

  // マウスの状態管理用
  const isMouseDownRef = useRef(false);
  const dragStartedRef = useRef(false);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);

  const openMainWindow = async () => {
    localStorage.setItem("focus_diary_textarea", "1");
    const main = await WebviewWindow.getByLabel("main");
    if (main) {
      await main.unminimize();
      await main.show();
      await main.setFocus();
    } else {
      console.warn("main window not found");
    }
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    isMouseDownRef.current = true;
    dragStartedRef.current = false;
    startPosRef.current = { x: e.screenX, y: e.screenY };
  };

  const handleMouseMove = async (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isMouseDownRef.current || dragStartedRef.current) return;
    if (!startPosRef.current) return;

    const dx = e.screenX - startPosRef.current.x;
    const dy = e.screenY - startPosRef.current.y;
    const distance = Math.sqrt(dx * dx + dy * dy);

    // 5px 以上動いたら「ドラッグ開始」とみなす（好みで調整OK）
    if (distance > 5) {
      dragStartedRef.current = true;
      try {
        await win.startDragging();
      } catch (err) {
        console.error("startDragging error:", err);
      }
    }
  };

  const handleMouseUp = async () => {
    const wasDragging = dragStartedRef.current;

    isMouseDownRef.current = false;
    dragStartedRef.current = false;
    startPosRef.current = null;

    // ドラッグしてなかったときだけ「クリック」扱い
    if (!wasDragging) {
      await openMainWindow();
    }
  };

  return (
  <div
    onMouseDown={handleMouseDown}
    onMouseMove={handleMouseMove}
    onMouseUp={handleMouseUp}
    style={{
      width: 64,
      height: 64,
      position: "absolute",
      left: 0,
      top: 0,
      background: "transparent",      // ウインドウいっぱいは完全透明
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      cursor: "grab",
      userSelect: "none",
      WebkitAppRegion: "no-drag",
      zIndex: 9999,
    } as React.CSSProperties}
  >
    <div
      style={{
        width: 48,                      // ← 少し小さくする
        height: 48,
        borderRadius: "50%",
        backgroundColor: "#4f46e5",     // 色はこっちに
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        color: "white",
        fontSize: 28,
      }}
    >
      <span style={{ transform: "translateX(2px) translateY(-2px)" }}>📝</span>
    </div>
  </div>
);

}

// ---------- どのウィンドウかで出し分ける ----------
function App() {
  const [label, setLabel] = useState<string | null>(null);

  useEffect(() => {
    const win = getCurrentWindow();
    setLabel(win.label); // "main" か "float" が入る
  }, []);

  // Google連携ボタンの呼び出し部分を削除し、既存のウィンドウ分岐のみ残す
  if (!label) return null;
  if (label === "float") {
    return <FloatButton />;
  }
  return <MainDiary />;
}

export default App;
