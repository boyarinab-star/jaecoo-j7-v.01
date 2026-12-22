import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import "./styles.css";

type Step = {
  level: "info" | "warn";
  message: string;
};

type DeviceInfo = {
  connected: boolean;
  adb_path: string | null;
  serial: string | null;
  model: string | null;
  android: string | null;
  message: string | null;
};

type PickedApk = {
  path: string;
  name: string;
  size: number;
};

const isAndroid = /android/i.test(navigator.userAgent);

type InstallResult = {
  package_name: string;
  steps: Step[];
};

const app = document.querySelector<HTMLDivElement>("#app");

if (!app) {
  throw new Error("App root not found");
}

type QueuedApk = {
  path: string;
  label: string;
};

let apkQueue: QueuedApk[] = [];
let selectedPackage: string | null = null;
let uninstallablePackages: string[] = [];
let busy = false;
let steps: Step[] = [];
let device: DeviceInfo | null = null;

app.innerHTML = `
  <section class="shell">
    <header class="topbar">
      <div>
        <h1>Jaecoo J7 / DesaySV Unlocker</h1>
        <p>${isAndroid ? "Установка APK и выдача прав на ГУ по USB OTG" : "Установка APK и массовая выдача прав на ГУ через ADB"}</p>
      </div>
      <div class="status" id="deviceStatus">Проверка ADB...</div>
    </header>

    <section class="notice">
      <strong>При установке или нажатии «Выдать права ВСЕМ» применяются расширенные разрешения.</strong>
      Включается флаг интеграции DesaySV, выдаются runtime-права (--user 0), системные AppOps (--uid),
      доступ поверх окон, работа в фоне без ограничений, VPN, геолокация и отключается авто-отзыв.
    </section>

    ${isAndroid ? `
    <section class="notice">
      <strong>Подключение ГУ к телефону.</strong>
      Кабель USB A–A от ГУ и переходник OTG USB A → USB-C в телефон. При первом подключении разрешите
      телефону доступ к USB-устройству, а на экране ГУ — отладку по USB («Всегда разрешать»).
    </section>` : ""}

    <section class="toolbar">
      <button id="checkDevice" type="button">Проверить ГУ</button>
      <button id="pickApk" type="button">${isAndroid ? "Добавить APK в очередь" : "Выбрать APK (можно несколько)"}</button>
      <button id="clearQueue" type="button" disabled>Очистить список</button>
    </section>

    <section class="device-panel" id="devicePanel"></section>

    <section class="drop-zone" id="dropZone">
      <div class="drop-icon">APK</div>
      <div>
        <h2>${isAndroid ? "Очередь установки APK" : "Перетащите один или несколько APK сюда"}</h2>
        <p id="selectedApkText"></p>
      </div>
    </section>

    <section class="actions">
      <button id="installNormalApk" class="primary" type="button" disabled>Установить и выдать все права</button>
      <button id="installCarApk" class="danger" type="button" disabled>Установить с правом управления авто (Device Owner)</button>
    </section>

        <section class="app-manager">
      <div class="app-manager-header">
        <h2>Управление приложениями</h2>
        <button id="loadApps" type="button">Обновить список</button>
      </div>
      <div style="display:flex; flex-direction:column; gap:10px;">
        <select id="packageSelect" aria-label="Выбор приложения" style="width:100%;">
          <option value="">Список не загружен</option>
        </select>
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:10px;">
          <button id="grantAllApp" class="primary" type="button" disabled>Выдать права выбранному</button>
          <button id="grantAllAppsBatch" class="primary" type="button" disabled>Выдать права ВСЕМ</button>
          <button id="uninstallApp" class="danger" type="button" disabled>Удалить выбранное</button>
        </div>
      </div>
    </section>

    <section class="app-manager">
      <div class="app-manager-header">
        <h2>Сервисы и утилиты ГУ</h2>
      </div>
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(190px, 1fr)); gap:10px;">
        <button id="startShizuku" class="primary" type="button">Запустить Shizuku</button>
        <button id="installAutoclicker" class="primary" type="button">Установить автокликер (RuStore)</button>
        <button id="openAndroidSettings" type="button">Настройки Android на ГУ</button>
      </div>
    </section>

    <section class="app-manager">
      <div class="app-manager-header">
        <h2>ADB-терминал</h2>
      </div>
      <div style="display:flex; flex-direction:column; gap:10px;">
        <div style="display:flex; gap:10px; flex-wrap:wrap;">
          <input id="adbCmdInput" type="text" placeholder="Введите shell-команду (например: pm list packages | grep setting)" style="flex:1; min-width:220px; padding:10px 12px; border-radius:10px; border:1px solid #cbd5e1; background:#ffffff; color:#0f172a; font-family:Consolas, monospace; font-size:13px;" />
          <button id="runAdbCmd" class="primary" type="button" style="min-width:130px;">Выполнить</button>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button type="button" class="adb-preset" data-cmd='pm list packages | grep -iE "setting|setup|engineer"' style="font-size:12px; padding:6px 10px;">Найти настройки ГУ</button>
          <button type="button" class="adb-preset" data-cmd="settings get secure enabled_accessibility_services" style="font-size:12px; padding:6px 10px;">Проверить автокликер</button>
          <button type="button" class="adb-preset" data-cmd="reboot" style="font-size:12px; padding:6px 10px;">Перезагрузить ГУ</button>
        </div>
      </div>
    </section>

    <section class="log-panel">
      <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:8px;">
        <div class="log-title" style="margin:0;">Журнал</div>
        <div style="display:flex; gap:8px;">
          <button id="copyLogBtn" type="button" style="font-size:12px; padding:6px 10px;">Скопировать журнал</button>
          <button id="clearLogBtn" type="button" style="font-size:12px; padding:6px 10px;">Очистить</button>
        </div>
      </div>
      <div id="log"></div>
    </section>
  </section>
`;

const checkDeviceButton = document.querySelector<HTMLButtonElement>("#checkDevice")!;
const pickApkButton = document.querySelector<HTMLButtonElement>("#pickApk")!;
const clearQueueButton = document.querySelector<HTMLButtonElement>("#clearQueue")!;
const installNormalApkButton = document.querySelector<HTMLButtonElement>("#installNormalApk")!;
const startShizukuButton = document.querySelector<HTMLButtonElement>("#startShizuku")!;
const adbCmdInput = document.querySelector<HTMLInputElement>("#adbCmdInput")!;
const runAdbCmdButton = document.querySelector<HTMLButtonElement>("#runAdbCmd")!;
const installAutoclickerButton = document.querySelector<HTMLButtonElement>("#installAutoclicker")!;
const openAndroidSettingsButton = document.querySelector<HTMLButtonElement>("#openAndroidSettings")!;
const installCarApkButton = document.querySelector<HTMLButtonElement>("#installCarApk")!;
const loadAppsButton = document.querySelector<HTMLButtonElement>("#loadApps")!;
const grantAllAppButton = document.querySelector<HTMLButtonElement>("#grantAllApp")!;
const grantAllAppsBatchButton = document.querySelector<HTMLButtonElement>("#grantAllAppsBatch")!;
const uninstallAppButton = document.querySelector<HTMLButtonElement>("#uninstallApp")!;
const packageSelect = document.querySelector<HTMLSelectElement>("#packageSelect")!;
const dropZone = document.querySelector<HTMLElement>("#dropZone")!;
const selectedApkText = document.querySelector<HTMLElement>("#selectedApkText")!;
const logEl = document.querySelector<HTMLElement>("#log")!;
const deviceStatus = document.querySelector<HTMLElement>("#deviceStatus")!;
const devicePanel = document.querySelector<HTMLElement>("#devicePanel")!;

function render() {
  checkDeviceButton.disabled = busy;
  pickApkButton.disabled = busy;
  clearQueueButton.disabled = busy || apkQueue.length === 0;
  installNormalApkButton.disabled = busy || apkQueue.length === 0;
  installCarApkButton.disabled = busy || apkQueue.length === 0;
  installNormalApkButton.textContent =
    apkQueue.length > 1
      ? `Установить все (${apkQueue.length} шт.) и выдать права`
      : "Установить приложение и выдать все права";
  loadAppsButton.disabled = busy;
  grantAllAppButton.disabled = busy || !selectedPackage;
  grantAllAppsBatchButton.disabled = busy || uninstallablePackages.length === 0;
  startShizukuButton.disabled = busy;
  uninstallAppButton.disabled = busy || !selectedPackage;
  dropZone.classList.toggle("busy", busy);
  renderPackageOptions();

   if (apkQueue.length === 0) {
    selectedApkText.textContent = isAndroid
      ? "Нажмите «Добавить APK в очередь» (можно добавить несколько файлов подряд)"
      : "или нажмите «Выбрать APK» (можно выделить несколько через Ctrl)";
  } else {
    selectedApkText.innerHTML = apkQueue
      .map((item, idx) => `${idx + 1}. ${escapeHtml(item.label)}`)
      .join("<br>");
  }
  
  deviceStatus.textContent = device?.connected ? "ГУ подключено" : "ADB не подключен";
  deviceStatus.className = `status ${device?.connected ? "ok" : "warn"}`;
  checkDeviceButton.className = device?.connected ? "connected-btn" : "disconnected-btn";

  const adb = device?.adb_path ?? (isAndroid ? "нет" : "не найден");
  const serial = device?.serial ?? "не определен";
  const model = device?.model ?? "не определена";
  const android = device?.android ?? "не определен";
  devicePanel.innerHTML = `
    <div><span>${isAndroid ? "Подключение" : "ADB"}</span><strong>${escapeHtml(adb)}</strong></div>
    <div><span>Серийный номер</span><strong>${escapeHtml(serial)}</strong></div>
    <div><span>Модель</span><strong>${escapeHtml(model)}</strong></div>
    <div><span>Android</span><strong>${escapeHtml(android)}</strong></div>
  `;

  logEl.innerHTML = steps
    .map((step) => `<div class="log-row ${step.level}">${escapeHtml(step.message)}</div>`)
    .join("");
  logEl.scrollTop = logEl.scrollHeight;
}

function addStep(level: Step["level"], message: string) {
  steps.push({ level, message });
  render();
}

function addSteps(nextSteps: Step[]) {
  steps.push(...nextSteps);
  render();
}

async function runBusy<T>(action: () => Promise<T>): Promise<T | null> {
  busy = true;
  render();
  try {
    return await action();
  } catch (error) {
    addStep("warn", String(error));
    return null;
  } finally {
    busy = false;
    render();
  }
}

async function refreshDevice() {
  await runBusy(async () => {
    addStep("info", "Проверяю ADB и подключенное устройство");
    if (isAndroid) {
      addStep("info", "Если на экране ГУ появится запрос отладки по USB — нажмите «Разрешить».");
    }
    device = await invoke<DeviceInfo>("check_device");
    addStep(device.connected ? "info" : "warn", device.connected ? "ГУ найдено" : "ГУ не найдено");
    if (!device.connected && device.message) {
      addStep("warn", device.message);
    }
  });
}

checkDeviceButton.addEventListener("click", refreshDevice);

loadAppsButton.addEventListener("click", () => {
  runBusy(async () => {
    addStep("info", "Загружаю список приложений");
    uninstallablePackages = await invoke<string[]>("list_uninstallable_packages");
    selectedPackage = uninstallablePackages[0] ?? null;
    addStep("info", `Найдено приложений: ${uninstallablePackages.length}`);
  });
});

packageSelect.addEventListener("change", () => {
  selectedPackage = packageSelect.value || null;
  render();
});

grantAllAppButton.addEventListener("click", () => {
  const packageName = selectedPackage;
  if (!packageName) {
    return;
  }

  if (!window.confirm(`Выдать все права приложению ${packageName}?`)) {
    return;
  }

  runBusy(async () => {
    addStep("info", `Выдаю все права: ${packageName}`);
    const result = await invoke<Step[]>("grant_all_permissions", { packageName });
    addSteps(result);
    addStep("info", `Готово: права выданы для ${packageName}`);
  });
});

grantAllAppsBatchButton.addEventListener("click", () => {
  if (uninstallablePackages.length === 0) {
    return;
  }

  if (!window.confirm(`Выдать все права ВСЕМ найденным приложениям (${uninstallablePackages.length} шт.)?`)) {
    return;
  }

  runBusy(async () => {
    addStep("info", `Запускаю массовую выдачу прав (${uninstallablePackages.length} приложений)...`);
    const result = await invoke<Step[]>("grant_all_apps_permissions");
    addSteps(result);
  });
});

openAndroidSettingsButton.addEventListener("click", () => {
  runBusy(async () => {
    addStep("info", "Запускаю системные настройки Android на ГУ...");
    const result = await invoke<Step[]>("open_android_settings");
    addSteps(result);
  });
});

installAutoclickerButton.addEventListener("click", () => {
  runBusy(async () => {
    addStep("info", "Устанавливаю и настраиваю автокликер кнопки «Установить» для RuStore...");
    const result = await invoke<Step[]>("install_and_enable_autoclicker");
    addSteps(result);
  });
});

function executeCustomAdb() {
  const command = adbCmdInput.value.trim();
  if (!command) return;
  runBusy(async () => {
    const result = await invoke<Step[]>("run_custom_adb", { command });
    addSteps(result);
  });
}

runAdbCmdButton.addEventListener("click", executeCustomAdb);
adbCmdInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    executeCustomAdb();
  }
});

const logContainer = document.querySelector<HTMLDivElement>("#log")!;
const copyLogButton = document.querySelector<HTMLButtonElement>("#copyLogBtn")!;
const clearLogButton = document.querySelector<HTMLButtonElement>("#clearLogBtn")!;

async function copyTextFallback(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Переходим к резервному методу для Android WebView
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.left = "-9999px";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } finally {
    document.body.removeChild(ta);
  }
  return ok;
}

copyLogButton.addEventListener("click", async () => {
  const text = logContainer.innerText.trim();
  if (!text) return;
  const copied = await copyTextFallback(text);
  const orig = copyLogButton.textContent;
  copyLogButton.textContent = copied ? "Скопировано!" : "Ошибка копирования";
  setTimeout(() => {
    copyLogButton.textContent = orig;
  }, 1500);
});

clearLogButton.addEventListener("click", () => {
  logContainer.innerHTML = "";
});

startShizukuButton.addEventListener("click", () => {
  runBusy(async () => {
    addStep("info", "Запускаю сервер Shizuku на ГУ...");
    const result = await invoke<Step[]>("start_shizuku");
    addSteps(result);
  });
});

uninstallAppButton.addEventListener("click", () => {
  const packageName = selectedPackage;
  if (!packageName) {
    return;
  }

  if (!window.confirm(`Удалить приложение ${packageName}?`)) {
    return;
  }

  runBusy(async () => {
    addStep("info", `Удаляю приложение: ${packageName}`);
    const result = await invoke<Step[]>("uninstall_package", { packageName });
    addSteps(result);
    uninstallablePackages = uninstallablePackages.filter((name) => name !== packageName);
    selectedPackage = uninstallablePackages[0] ?? null;
    await refreshDevice();
  });
});

clearQueueButton.addEventListener("click", () => {
  apkQueue = [];
  addStep("info", "Очередь установки очищена");
  render();
});

pickApkButton.addEventListener("click", () => {
  runBusy(async () => {
    if (isAndroid) {
      const pickedList = await invoke<PickedApk[]>("pick_apk_mobile");
      let added = 0;
      for (const picked of pickedList) {
        if (!apkQueue.some((item) => item.path === picked.path)) {
          apkQueue.push({
            path: picked.path,
            label: `${picked.name} (${formatSize(picked.size)})`,
          });
          added++;
        }
      }
      if (added > 0) {
        addStep("info", `Добавлено APK в очередь: ${added} (всего в списке: ${apkQueue.length})`);
      }
      return;
    }

    const picked = await open({
      multiple: true,
      filters: [{ name: "Android APK", extensions: ["apk"] }],
    });

    const files = Array.isArray(picked) ? picked : typeof picked === "string" ? [picked] : [];
    let added = 0;
    for (const filePath of files) {
      if (!apkQueue.some((item) => item.path === filePath)) {
        const shortName = filePath.split(/[/\\]/).pop() ?? filePath;
        apkQueue.push({ path: filePath, label: shortName });
        added++;
      }
    }
    if (added > 0) {
      addStep("info", `Добавлено APK в очередь: ${added} (всего в списке: ${apkQueue.length})`);
    }
  });
});

installNormalApkButton.addEventListener("click", () => installSelectedApk(false));

installCarApkButton.addEventListener("click", () => {
  const confirmed = window.confirm(
    "Этот режим может сделать приложение Device Owner, очистить данные Bluetooth и выдать расширенные ADB-права. Продолжить?"
  );
  if (confirmed) {
    installSelectedApk(true);
  }
});

function installSelectedApk(carManagement: boolean) {
  if (apkQueue.length === 0) {
    return;
  }

  const queueSnapshot = [...apkQueue];
  runBusy(async () => {
    const mode = carManagement ? "с правом управления авто" : "обычного приложения";
    addStep("info", `=== ПАКЕТНАЯ УСТАНОВКА: ${queueSnapshot.length} APK (режим: ${mode}) ===`);

    let successCount = 0;
    let failCount = 0;

    for (let i = 0; i < queueSnapshot.length; i++) {
      const item = queueSnapshot[i];
      addStep("info", `[${i + 1}/${queueSnapshot.length}] Устанавливаю: ${item.label}`);
      try {
        const result = await invoke<InstallResult>("install_apk", {
          apkPath: item.path,
          carManagement,
        });
        addSteps(result.steps);
        addStep("info", `[${i + 1}/${queueSnapshot.length}] Готово: ${result.package_name}`);
        successCount++;
        apkQueue = apkQueue.filter((q) => q.path !== item.path);
      } catch (error) {
        addStep("warn", `[${i + 1}/${queueSnapshot.length}] Ошибка установки ${item.label}: ${String(error)}`);
        failCount++;
      }
      render();
    }

    addStep(
      failCount === 0 ? "info" : "warn",
      `=== ПАКЕТНАЯ УСТАНОВКА ЗАВЕРШЕНА: успешно ${successCount}, с ошибками ${failCount} ===`
    );
    await refreshDevice();
  });
}

dropZone.addEventListener("click", () => pickApkButton.click());

if (!isAndroid) {
  getCurrentWebview().onDragDropEvent((event) => {
    if (event.payload.type === "over") {
      dropZone.classList.add("over");
    } else if (event.payload.type === "drop") {
      dropZone.classList.remove("over");
      const apks = event.payload.paths.filter((path) => path.toLowerCase().endsWith(".apk"));
      if (apks.length > 0) {
        let added = 0;
        for (const apk of apks) {
          if (!apkQueue.some((item) => item.path === apk)) {
            const shortName = apk.split(/[/\\]/).pop() ?? apk;
            apkQueue.push({ path: apk, label: shortName });
            added++;
          }
        }
        addStep("info", `Принято APK в очередь: ${added} (всего в списке: ${apkQueue.length})`);
        render();
      } else {
        addStep("warn", "Перетащенные файлы не похожи на APK");
      }
    } else {
      dropZone.classList.remove("over");
    }
  });
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / 1024 / 1024).toFixed(1)} МБ`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderPackageOptions() {
  if (uninstallablePackages.length === 0) {
    packageSelect.innerHTML = `<option value="">Список не загружен</option>`;
    return;
  }

  if (!selectedPackage || !uninstallablePackages.includes(selectedPackage)) {
    selectedPackage = uninstallablePackages[0];
  }

  packageSelect.innerHTML = uninstallablePackages
    .map((packageName) => {
      const selected = packageName === selectedPackage ? " selected" : "";
      return `<option value="${escapeHtml(packageName)}"${selected}>${escapeHtml(packageName)}</option>`;
    })
    .join("");
}

document.body.classList.toggle("mobile", isAndroid);
refreshDevice();
render(); 
