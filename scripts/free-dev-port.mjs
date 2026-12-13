// Automatically frees port 5173 if an orphaned local Vite node process is still holding it
// from a previous Tauri dev session, preventing "Error: Port 5173 is already in use".

import { execSync } from "node:child_process"

const PORT = 5173

function freePortWindows(port) {
  try {
    const out = execSync(
      `powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique"`,
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
    ).trim()
    if (!out) return

    const pids = out
      .split(/\r?\n/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0 && n !== process.pid)

    for (const pid of pids) {
      try {
        execSync(`taskkill /PID ${pid} /T /F`, { stdio: "ignore" })
        console.log(`[predev] Freed port ${port} (stopped stale process PID ${pid}).`)
      } catch {
        // Ignore if process already exited
      }
    }
  } catch {
    // Port is already free
  }
}

if (process.platform === "win32") {
  freePortWindows(PORT)
}
