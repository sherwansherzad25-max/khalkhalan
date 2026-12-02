window.addEventListener('afterprint', function() {});

let isSaleProcessed = false; 
let isReturnMode = false;
let systemUnlocked = false;
let pendingTab = '';
let html5QrCode = null; 
let currentScannerTarget = null;
let currentDebtMode = 'customer'; 
let pendingExtendDateName = '';
let currentQuickAction = '';
let typingTimer;

// --- یارمەتیدەرەکانی پاراستن (XSS) ---
function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
}
function jsArg(s) {
    return "'" + String(s == null ? '' : s)
        .replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, ' ')
        .replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + "'";
}

// --- سنووری ئاگادارکردنەوەی کەمی مەخزەن ---
const LOW_STOCK_LIMIT = 10;
function itemLowLimit(item) { return item && item.minQty > 0 ? item.minQty : LOW_STOCK_LIMIT; }

// --- ڕۆژی کار: لە کاتی دەستپێکی یەکەم کاشێرەوە دەست پێدەکات، و کاتێک دوایین شیفت دادەخرێت تەواو دەبێت ---
function getDayState() { try { return JSON.parse(localStorage.getItem('khalkhalanDay')) || null; } catch (e) { return null; } }
function ensureDayOpen() {
    const d = getDayState();
    if (!d || d.end) localStorage.setItem('khalkhalanDay', JSON.stringify({ start: Date.now(), end: null }));
}
function endDayIfNoOpenShifts() {
    let shifts = [];
    try { shifts = JSON.parse(localStorage.getItem('khalkhalanShifts')) || []; } catch (e) {}
    if (shifts.some(x => !x.end)) return;
    const d = getDayState();
    if (d && !d.end) { d.end = Date.now(); localStorage.setItem('khalkhalanDay', JSON.stringify(d)); }
}
function getDayRange() {
    const d = getDayState();
    if (d && d.start) return { start: d.start, end: d.end || Infinity };
    const t = new Date(); t.setHours(0, 0, 0, 0);
    return { start: t.getTime(), end: Infinity };
}
function inToday(ts) { const r = getDayRange(); return ts >= r.start && ts <= r.end; }

// --- پرێنتی خۆکار (ئارەزوومەندانە، تەنها بۆ ئەم ئامێرە) ---
function isAutoPrintOn() { return localStorage.getItem('khalkhalanAutoPrint') !== 'off'; }
function updateAutoPrintBtn() {
    const b = document.getElementById('autoPrintToggleBtn');
    if (b) b.innerHTML = isAutoPrintOn() ? '🖨️ پرێنتی خۆکار: چالاک' : '🖨️ پرێنتی خۆکار: ناچالاک';
}
function toggleAutoPrint() {
    localStorage.setItem('khalkhalanAutoPrint', isAutoPrintOn() ? 'off' : 'on');
    updateAutoPrintBtn();
}
updateAutoPrintBtn();

// --- دەنگی فرۆشتن (Beep) ---
function playSaleBeep() {
    try {
        if (!window._saleAudioCtx) window._saleAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
        const audioCtx = window._saleAudioCtx;
        if (audioCtx.state === 'suspended') audioCtx.resume();
        const osc = audioCtx.createOscillator();
        osc.type = 'sine'; 
        osc.frequency.setValueAtTime(880, audioCtx.currentTime);
        osc.connect(audioCtx.destination); 
        osc.start(); 
        osc.stop(audioCtx.currentTime + 0.15);
    } catch(e) {}
}

// --- کاتی زیندوو و ئاماری ڕۆژانە ---
function updateLiveClock() {
    const now = new Date();
    const timeStr = now.toLocaleTimeString('en-US', {hour:'2-digit', minute:'2-digit', second:'2-digit'});
    const dateStr = now.toLocaleDateString('en-GB');
    const clockEl = document.getElementById('liveClockDisplay');
    if(clockEl) clockEl.innerText = dateStr + " | " + timeStr;

    const history = JSON.parse(localStorage.getItem('khalkhalanSalesData')) || [];
    let startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const todayCount = history.filter(rec => inToday(rec.timestamp)).length;
    const countEl = document.getElementById('todaySalesCount');
    if(countEl) countEl.innerText = todayCount;
}
setInterval(updateLiveClock, 1000);

// --- داخستنی بازاڕ و ڕاپۆرتی شیفت ---
function closeMarketReport() {
    const history = JSON.parse(localStorage.getItem('khalkhalanSalesData')) || [];
    const expenses = JSON.parse(localStorage.getItem('khalkhalanExpenses')) || [];
    const now = new Date();
    let startOfDay = new Date(now);
    startOfDay.setHours(0, 0, 0, 0);

    let tRev = 0, tProf = 0, tRet = 0, rProf = 0, tExp = 0;
    
    history.forEach(rec => {
        if (inToday(rec.timestamp)) {
            if(rec.isReturn) {
                tRet += Math.abs(rec.totalNum);
                rProf += Math.abs(rec.totalProfit || 0);
            } else {
                tRev += rec.totalNum;
                tProf += (rec.totalProfit || 0);
            }
        }
    });
    
    expenses.forEach(e => {
        if(inToday(e.timestamp)) tExp += e.amount;
    });

    let netRev = tRev - tRet;
    let netProf = tProf - rProf;
    let finalSafi = netProf - tExp;

    let content = `
        <div id="captureAreaDaily" class="receipt-print" dir="rtl" style="color:var(--text-color); background:var(--container-bg);">
            <h2 style="text-align:center; margin-bottom:5px; color:var(--text-color);">ڕاپۆرتی ڕۆژانە (داخستنی بازاڕ)</h2>
            <p style="text-align:center; margin-bottom:15px; font-size:12px; color:var(--text-color);">بەروار: ${now.toLocaleDateString('en-GB')} | کات: ${now.toLocaleTimeString('en-US', {hour:'2-digit', minute:'2-digit'})}</p>
            <div style="border: 1px dashed var(--border-color); padding:15px; margin-bottom:10px; text-align:right; font-size:14px; line-height:1.8;">
                <p style="margin:0; display:flex; justify-content:space-between; color:var(--text-color);"><span>🛒 کۆی فرۆشراو:</span> <b>${tRev.toLocaleString()} دینار</b></p>
                <p style="margin:0; display:flex; justify-content:space-between; color:var(--danger);"><span>🔄 کۆی گەڕاوە:</span> <b>${tRet.toLocaleString()} دینار</b></p>
                <p style="margin:0; display:flex; justify-content:space-between; color:var(--danger);"><span>💸 خەرجییەکان:</span> <b>${tExp.toLocaleString()} دینار</b></p>
                <hr style="border:0; border-top:1px dashed var(--border-color); margin:10px 0;">
                <p style="margin:0; display:flex; justify-content:space-between; color:var(--primary);"><span>💰 سافی داهات:</span> <b>${netRev.toLocaleString()} دینار</b></p>
                <p style="margin:0; display:flex; justify-content:space-between; color:var(--success);"><span>📈 سافی قازانج:</span> <b>${netProf.toLocaleString()} دینار</b></p>
                <div style="text-align:center; background:var(--input-bg); padding:10px; border-radius:8px; margin-top:15px; border:1px solid var(--border-color);">
                    <h3 style="margin:0; color:var(--accent);">صافی سندووق (پارەی ماوە)</h3>
                    <span style="font-size:22px; font-weight:bold; color:var(--text-color);">${finalSafi.toLocaleString()} دینار</span>
                </div>
            </div>
        </div>
    `;
    document.getElementById('modalBody').innerHTML = content;
    document.getElementById('modalBtns').innerHTML = `<button class="btn btn-print" onclick="window.print()">🖨️ پرێنت</button><button class="btn btn-close" onclick="closeModal()">داخستن</button>`;
    document.getElementById('receiptModal').style.display = 'flex';
}

// --- مۆد و شاشە ---
function toggleTheme() {
    const body = document.body;
    if (body.getAttribute('data-theme') === 'dark') {
        body.removeAttribute('data-theme');
        localStorage.setItem('khalkhalanThemePref', 'light');
    } else {
        body.setAttribute('data-theme', 'dark');
        localStorage.setItem('khalkhalanThemePref', 'dark');
    }
}
if(localStorage.getItem('khalkhalanThemePref') === 'dark') document.body.setAttribute('data-theme', 'dark');

function toggleFullScreen() {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(err => {});
    else document.exitFullscreen();
}

// --- سیستەمی چوونەژوورەوە و دەسەڵاتەکان ---
function openLockModal() {
    if(systemUnlocked) {
        systemUnlocked = false;
        document.body.classList.add('locked');
        let btn = document.getElementById('lockToggleBtn');
        btn.innerHTML = '🔒 کاشێر';
        btn.style.backgroundImage = 'var(--grad-danger)';
        goHome(); 
    } else {
        document.getElementById('pinModal').style.display = 'flex';
        setTimeout(() => document.getElementById('adminPinInput').focus(), 100);
    }
}

function closePinModal() { 
    document.getElementById('pinModal').style.display = 'none'; 
    document.getElementById('adminPinInput').value = ''; 
    pendingTab = '';
}

function verifyPin() {
    const input = document.getElementById('adminPinInput').value;
    const savedPin = String(localStorage.getItem('khalkhalanAdminPin') || '0000').replace(/^"(.*)"$/, '$1');
    if(input === savedPin) {
        systemUnlocked = true;
        document.body.classList.remove('locked');
        let btn = document.getElementById('lockToggleBtn');
        btn.innerHTML = '🔓 بەڕێوەبەر';
        btn.style.backgroundImage = 'var(--grad-success)';
        closePinModal();
        if(pendingTab) { switchTab(pendingTab); pendingTab = ''; }
    } else {
        alert("پاسۆردەکە هەڵەیە!");
        document.getElementById('adminPinInput').value = '';
    }
}

function goHome() {
    const activeTab = document.querySelector('.tab-content.active');
    if (activeTab && activeTab.id === 'tab-sales') {
        const gtSales = unformat(document.getElementById('grandTotalSales').innerText);
        if (gtSales > 0 && !isSaleProcessed && !confirm("⚠️ وەسڵی فرۆشتنەکەت سەیڤ نەکردووە!\nدڵنیای دەتەوێت بگەڕێیتەوە سەرەتا؟")) return; 
    }
    if (activeTab && activeTab.id === 'tab-compare') {
        const gtComp = unformat(document.getElementById('grandTotal').innerText);
        if (gtComp > 0 && !confirm("⚠️ وەسڵی بەراوردەکەت سەیڤ نەکردووە!\nدڵنیای دەتەوێت بگەڕێیتەوە سەرەتا؟")) return;
    }

    document.getElementById('mainDashboard').style.display = 'grid';
    document.querySelectorAll('.tab-content').forEach(tab => tab.classList.remove('active'));
}

function switchTab(tabId) {
    const adminTabs = ['tab-inventory', 'tab-offers', 'tab-stats', 'tab-expenses', 'tab-debts', 'tab-backup', 'tab-stock', 'tab-expiry', 'tab-item-report', 'tab-insights', 'tab-purchase', 'tab-stocktake', 'tab-prices', 'tab-customers', 'tab-activity'];
    if (adminTabs.includes(tabId) && !systemUnlocked) {
        pendingTab = tabId;
        document.getElementById('pinModal').style.display = 'flex';
        setTimeout(() => document.getElementById('adminPinInput').focus(), 100);
        return;
    }

    const activeTab = document.querySelector('.tab-content.active');
    if (activeTab && activeTab.id === 'tab-sales' && tabId !== 'tab-sales') {
        const gtSales = unformat(document.getElementById('grandTotalSales').innerText);
        if (gtSales > 0 && !isSaleProcessed && !confirm("⚠️ وەسڵی فرۆشتنەکەت سەیڤ نەکردووە!\nدڵنیای دەتەوێت بچیتە بەشێکی تر؟")) return; 
    }
    if (activeTab && activeTab.id === 'tab-compare' && tabId !== 'tab-compare') {
        const gtComp = unformat(document.getElementById('grandTotal').innerText);
        if (gtComp > 0 && !confirm("⚠️ وەسڵی بەراوردەکەت سەیڤ نەکردووە!\nدڵنیای دەتەوێت بچیتە بەشێکی تر؟")) return;
    }

    document.getElementById('mainDashboard').style.display = 'none';
    document.querySelectorAll('.tab-content').forEach(tab => tab.classList.remove('active'));
    document.getElementById(tabId).classList.add('active');
    
    if(tabId === 'tab-stats') calculateGeneralStats();
    if(tabId === 'tab-stock') renderStockOverview();
    if(tabId === 'tab-insights') { calculateDeadStock(); calculatePeakHours(); }
    if(tabId === 'tab-expiry' && typeof renderExpiry === 'function') renderExpiry();
    if(tabId === 'tab-expenses') renderExpensesTable();
    if(tabId === 'tab-inventory') renderInventoryTable();
    if(tabId === 'tab-offers') renderOffersTable();
    if(tabId === 'tab-debts') {
        document.getElementById('modeCustomer').checked = true;
        switchDebtMode('customer');
    }
}

// --- یارمەتیدەرەکان ---
function unformat(val) {
    if (!val) return 0;
    return parseFloat(val.toString().replace(/,/g, '')) || 0;
}

document.addEventListener('input', function (e) {
    if (e.target.classList.contains('format-num')) {
        let val = e.target.value;
        val = val.replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/[^0-9.]/g, '');
        if (val !== "") {
            let parts = val.split('.');
            parts[0] = parseInt(parts[0], 10).toLocaleString('en-US');
            e.target.value = parts.length > 1 ? parts[0] + '.' + parts[1] : parts[0];
        } else {
            e.target.value = "";
        }
    }
});

function numberToKurdishWords(num) {
    if (num === 0) return "سفر";
    if (num < 0) return "سالب " + numberToKurdishWords(Math.abs(num));
    const units = ["", "یەک", "دوو", "سێ", "چوار", "پێنج", "شەش", "حەوت", "هەشت", "نۆ"];
    const tens = ["", "دە", "بیست", "سی", "چل", "پەنجا", "شەست", "حەفتا", "هەشتا", "نەوەد"];
    const teans = ["دە", "یازدە", "دوازدە", "سێزدە", "چواردە", "پازدە", "شازدە", "حەڤدە", "هەژدە", "نۆزدە"];
    const hundreds = ["", "سەد", "دوو سەد", "سێ سەد", "چوار سەد", "پێنج سەد", "شەش سەد", "حەوت سەد", "هەشت سەد", "نۆ سەد"];
    
    function convertTenths(n) {
        if (n < 10) return units[n];
        if (n >= 10 && n < 20) return teans[n - 10];
        let u = n % 10; let t = Math.floor(n / 10);
        return tens[t] + (u > 0 ? " و " + units[u] : "");
    }
    function convertHundreds(n) {
        if (n < 100) return convertTenths(n);
        let u = n % 100; let h = Math.floor(n / 100);
        return hundreds[h] + (u > 0 ? " و " + convertTenths(u) : "");
    }
    if (num < 1000) return convertHundreds(num);
    if (num < 1000000) {
        let u = num % 1000; let t = Math.floor(num / 1000);
        return (t === 1 ? "" : convertHundreds(t) + " ") + "هەزار" + (u > 0 ? " و " + convertHundreds(u) : "");
    }
    if (num < 1000000000) {
        let u = num % 1000000; let m = Math.floor(num / 1000000);
        return convertHundreds(m) + " ملیۆن" + (u > 0 ? " و " + numberToKurdishWords(u) : "");
    }
    return num.toLocaleString(); 
}

window.onload = function() { 
    loadHistory(); 
    loadSalesHistory(); 
    calculateAllSales(); 
    calculateAllCompare(); 
    document.getElementById('modeCustomer').checked = true; 
    switchDebtMode('customer'); 
    renderInventoryTable(); 
    renderExpensesTable(); 
    checkLowStock(); 
    updateLiveClock();
    
    const lastBackup = localStorage.getItem('khalkhalanLastBackupReminder');
    const now = Date.now();
    const threeDays = 3 * 24 * 60 * 60 * 1000;
    if (!lastBackup || (now - parseInt(lastBackup)) > threeDays) {
        setTimeout(() => {
            const history = JSON.parse(localStorage.getItem('khalkhalanSalesData')) || [];
            if(history.length > 10) {
                const banner = document.createElement('div');
                banner.id = 'backupReminderBanner';
                banner.innerHTML = `<span>💾 یادەوەری: ئەمڕۆ پشتیوانی (Backup) نەکردووی!</span><button onclick="document.getElementById('backupReminderBanner').remove(); localStorage.setItem('khalkhalanLastBackupReminder','${now}');" style="background:white;color:var(--warning);border:none;border-radius:8px;padding:6px 12px;font-weight:bold;cursor:pointer;">باشە</button>`;
                document.body.appendChild(banner);
            }
        }, 3000);
    }
};

// --- کامێرا و سکانەر ---
let scannerBusy = false;
let scannerCancelled = false;

async function openScanner(btnElem, targetId = null) {
    if (scannerBusy) return;
    currentScannerTarget = targetId ? document.getElementById(targetId) : btnElem.previousElementSibling;

    if (typeof Html5Qrcode === 'undefined') {
        alert("هەڵە: فایلی سکانەر (html5-qrcode.min.js) نەدۆزرایەوە! دڵنیابە لە تەنیشت index.html دایە.");
        return;
    }
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        alert("هەڵە: کامێرا تەنها لەسەر لینکی ئارام (https://) کار دەکات. لینکی ئەپەکە بە https بکەرەوە.");
        return;
    }

    scannerBusy = true;
    scannerCancelled = false;
    let handled = false;
    document.getElementById('scannerModal').style.display = 'flex';

    // پاککردنەوەی نمونەی پێشوو بۆ ئەوەی کامێرا دووبارە بکرێتەوە
    if (html5QrCode) {
        try { await html5QrCode.stop(); } catch (e) {}
        try { html5QrCode.clear(); } catch (e) {}
        html5QrCode = null;
    }
    // تەنها جۆرە بارکۆدەکانی کاڵا (ITF/Codabar/RSS زۆرجار ژمارەی هەڵە دەخوێننەوە، بۆیە لابراون)
    let formats;
    try {
        const F = window.Html5QrcodeSupportedFormats;
        if (F) formats = [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128, F.CODE_39, F.CODE_93, F.QR_CODE].filter(v => v !== undefined);
    } catch (e) { formats = undefined; }
    try {
        const cfg = { verbose: false, experimentalFeatures: { useBarCodeDetectorIfSupported: true } };
        if (formats && formats.length) cfg.formatsToSupport = formats;
        html5QrCode = new Html5Qrcode("reader", cfg);
    } catch (e) {
        html5QrCode = new Html5Qrcode("reader");
    }

    // چوارگۆشەی سکان بە درێژی (بۆ بارکۆدی هێڵی)، بەپێی پانی شاشە
    const rw = document.getElementById('reader').clientWidth || 280;
    const bw = Math.max(150, Math.min(rw - 20, 300));
    const scanCfg = { fps: 10, qrbox: { width: bw, height: Math.round(bw * 0.55) } };

    // بۆ دڵنیایی: بارکۆدی هێڵی دەبێت دوو جار بە یەک شێوە بخوێندرێتەوە، و ژمارەی کۆنترۆڵی دروست بێت
    let lastRead = '', sameCount = 0;
    const onScan = (decodedText, decodedResult) => {
        if (handled) return;
        const text = normCode(decodedText);
        if (!text) return;
        let fmt = '';
        try { fmt = String(decodedResult && decodedResult.result && decodedResult.result.format && decodedResult.result.format.formatName || '').toUpperCase(); } catch (e) { }
        const isQr = fmt.indexOf('QR') !== -1;
        const checkable = fmt.indexOf('EAN') !== -1 || fmt.indexOf('UPC_A') !== -1 || (!fmt && /^\d{13}$/.test(text));
        if (checkable && !gtinValid(text)) return; // خوێندنەوەی هەڵە، بەردەوام بە لە سکان
        if (!isQr) {
            sameCount = text === lastRead ? sameCount + 1 : 1;
            lastRead = text;
            if (sameCount < 2) return;
        }
        handled = true;
        try { if (navigator.vibrate) navigator.vibrate(60); } catch (e) { }
        try { playSaleBeep(); } catch (e) { }
        const target = currentScannerTarget;
        closeScanner();
        if (!target) return;
        target.value = text;
        target.dispatchEvent(new Event('input', { bubbles: true }));
        setTimeout(() => {
            if (targetId === 'empInvCode') searchAddInventory(target);
            else if (targetId === 'offerSearchCode') searchForOffer(target);
            else if (targetId === 'invCode') autoFillInventory(target.value);
            else if (target.classList && target.classList.contains('item-code-input')) {
                if (target.getAttribute('data-item-name')) handleItemChange(target);
                else if (target.closest('#itemsBodySales')) notifyCodeNotFound(target);
            }
        }, 300);
    };

    try {
        try {
            await html5QrCode.start({ facingMode: "environment" }, scanCfg, onScan, () => {});
        } catch (e1) {
            const cams = await Html5Qrcode.getCameras();
            if (!cams || !cams.length) throw e1;
            const back = cams.find(c => /back|rear|environment|پشت/i.test(c.label || '')) || cams[cams.length - 1];
            await html5QrCode.start(back.id, scanCfg, onScan, () => {});
        }
        // ئەگەر لە کاتی کردنەوەدا داخرا، کامێراکە بوەستێنە
        if (scannerCancelled) { try { await html5QrCode.stop(); html5QrCode.clear(); } catch (e) {} }
    } catch (err) {
        closeScanner();
        const m = String((err && (err.message || err)) || '');
        if (/Permission|NotAllowed|denied/i.test(m)) alert("هەڵە: ڕێگەی کامێرا نەدراوە! لە ڕێکخستنی وێبگەڕ ڕێگە بدە بە کامێرا.");
        else if (/NotFound|no camera|Requested device/i.test(m)) alert("هەڵە: هیچ کامێرایەک نەدۆزرایەوە.");
        else if (/NotReadable|in use|Could not start/i.test(m)) alert("هەڵە: کامێرا لەلایەن ئەپێکی تر بەکاردێت. ئەپەکانی تر دابخە.");
        else alert("نەتوانرا کامێرا بکرێتەوە! " + m);
    } finally {
        scannerBusy = false;
    }
}

function closeScanner() {
    scannerCancelled = true;
    document.getElementById('scannerModal').style.display = 'none';
    const q = html5QrCode;
    if (q) {
        Promise.resolve().then(() => q.stop()).then(() => { try { q.clear(); } catch (e) {} }).catch(() => {});
    }
}

// --- خەرجییەکان ---
function getExpenses() { return JSON.parse(localStorage.getItem('khalkhalanExpenses')) || []; }
function saveExpense() {
    const amt = unformat(document.getElementById('expAmount').value);
    const name = document.getElementById('expName').value.trim();
    if(amt <= 0 || !name) return alert("تکایە جۆر و بڕی خەرجییەکە بە دروستی بنووسە!");
    let exp = getExpenses(); const now = new Date();
    exp.unshift({ timestamp: now.getTime(), date: now.toLocaleDateString('en-GB') + " " + now.toLocaleTimeString('en-US', {hour:'2-digit', minute:'2-digit'}), amount: amt, name: name });
    localStorage.setItem('khalkhalanExpenses', JSON.stringify(exp));
    document.getElementById('expAmount').value = ''; document.getElementById('expName').value = '';
    renderExpensesTable(); alert("خەرجییەکە تۆمارکرا.");
}

function renderExpensesTable() {
    const exp = getExpenses(); const tbody = document.getElementById('expenseTableBody'); if(!tbody) return;
    tbody.innerHTML = ''; let monthTotal = 0; const now = new Date(); const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    exp.forEach((e, idx) => {
        if(e.timestamp >= startOfMonth) { 
            monthTotal += e.amount;
            const tr = document.createElement('tr');
            tr.innerHTML = `<td style="font-weight:bold;">${escHtml(e.name)}</td><td style="font-size:11px; direction:ltr;">${e.date}</td><td style="color:var(--danger); font-weight:bold;">${e.amount.toLocaleString()}</td><td><button class="btn-delete-row" onclick="deleteExpense(${idx})">🗑️</button></td>`;
            tbody.appendChild(tr);
        }
    });
    if(tbody.innerHTML === '') tbody.innerHTML = '<tr><td colspan="4" style="color:#999; padding:15px;">هیچ خەرجییەکی ئەم مانگە نییە</td></tr>';
    document.getElementById('totalMonthlyExpenseLabel').innerText = monthTotal.toLocaleString();
}

function deleteExpense(idx) {
    if(confirm("دڵنیای لە سڕینەوەی ئەم خەرجییە؟")) { let exp = getExpenses(); exp.splice(idx, 1); localStorage.setItem('khalkhalanExpenses', JSON.stringify(exp)); renderExpensesTable(); }
}

// --- مەخزەن و کاڵاکان ---
// هەموو کاڵایەک بەهای سەلامەتی هەبێت، بۆ ئەوەی یەک کاڵای تێکچوو گەڕانی هەموو کاڵاکان تێک نەدات
function getInventory() {
    let inv;
    try { inv = JSON.parse(localStorage.getItem('khalkhalanInventory')) || {}; } catch (e) { inv = {}; }
    if (typeof inv !== 'object' || Array.isArray(inv)) inv = {};
    Object.keys(inv).forEach(k => {
        const it = inv[k];
        if (!it || typeof it !== 'object') { delete inv[k]; return; }
        it.name = String(it.name == null || it.name === '' ? k : it.name);
        it.buyPrice = +it.buyPrice || 0;
        it.sellPrice = +it.sellPrice || 0;
        it.discount = +it.discount || 0;
        if (it.qty == null || isNaN(+it.qty)) delete it.qty; else it.qty = +it.qty;
        if (it.packCode == null) it.packCode = '';
    });
    return inv;
}

/* ---------- بارکۆد: یەکخستنی شێوەی کۆد ----------
   ژمارەی کوردی/عەرەبی (٠-٩ و ۰-۹) دەبێتە ئینگلیزی، پیتی نەبینراو (RTL marks) و بۆشایی لادەبرێن.
   UPC-A (١٢ ژمارە) و هەمان کۆد بە EAN-13 (بە سفرێک لە پێشەوە) وەک یەک دادەنرێن. */
function normCode(s) {
    return String(s == null ? '' : s)
        .replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
        .replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))
        .replace(/[​-‏‪-‮⁦-⁩﻿ \s]/g, '');
}
function codeKey(s) { const c = normCode(s).toLowerCase(); return /^\d{12}$/.test(c) ? '0' + c : c; }
function findInvKey(inv, raw) {
    const k = codeKey(raw); if (!k) return null;
    if (inv[raw]) return raw;
    return Object.keys(inv).find(c => codeKey(c) === k) || null;
}
function findPackKey(inv, raw) {
    const k = codeKey(raw); if (!k) return null;
    return Object.keys(inv).find(c => inv[c].packCode && codeKey(inv[c].packCode) === k) || null;
}
// پشکنینی ژمارەی کۆنترۆڵی بارکۆدی EAN-8 / UPC-A / EAN-13 / GTIN-14
function gtinValid(s) {
    if (!/^(\d{8}|\d{12,14})$/.test(s)) return true;
    const d = s.split('').map(Number), check = d.pop();
    let sum = 0;
    d.reverse().forEach((n, i) => { sum += n * (i % 2 === 0 ? 3 : 1); });
    return (10 - sum % 10) % 10 === check;
}
function saveInventory(data) { localStorage.setItem('khalkhalanInventory', JSON.stringify(data)); renderInventoryTable(); checkLowStock(); }

function checkLowStock() {
    const inv = getInventory(); let count = 0;
    Object.values(inv).forEach(item => { if(item.qty !== undefined && item.qty <= itemLowLimit(item)) count++; });
    const badge = document.getElementById('lowStockBadge');
    if(badge) { badge.innerText = count; badge.style.display = count > 0 ? 'inline-block' : 'none'; }
}

function openLowStockModal() {
    const inv = getInventory(); const tbody = document.getElementById('lowStockTableBody'); tbody.innerHTML = ''; let hasItems = false;
    Object.keys(inv).forEach(code => {
        const item = inv[code];
        if(item.qty !== undefined && item.qty <= itemLowLimit(item)) {
            hasItems = true; tbody.innerHTML += `<tr><td style="font-weight:bold; color:var(--primary);">${escHtml(item.name)}</td><td style="color:var(--danger); font-weight:bold; font-size:16px;">${item.qty}</td></tr>`;
        }
    });
    if(!hasItems) tbody.innerHTML = `<tr><td colspan="2" style="color:#999; padding:15px; text-align:center;">هیچ کاڵایەک کەم نییە. مەخزەن پڕە!</td></tr>`;
    document.getElementById('lowStockModal').style.display = 'flex';
}
function closeLowStockModal() { document.getElementById('lowStockModal').style.display = 'none'; }

function searchAddInventory(inputElem) {
    const val = inputElem.value.trim().toLowerCase();
    const listDiv = document.getElementById('addInvAutocompleteList');
    listDiv.innerHTML = '';
    if(!val) { listDiv.style.display = 'none'; document.getElementById('empInvName').value = ''; return; }

    const inv = getInventory(); let matches = [];
    // بارکۆدی تەواو (سکان یان نووسین) → ڕاستەوخۆ کاڵاکە هەڵبژێرە
    const exact = findInvKey(inv, inputElem.value);
    if (exact) {
        inputElem.value = exact;
        document.getElementById('empInvName').value = inv[exact].name;
        inputElem.style.borderColor = 'var(--success)';
        listDiv.style.display = 'none';
        return;
    }
    inputElem.style.borderColor = 'var(--border-color)';
    const nval = normCode(val);
    Object.keys(inv).forEach(code => {
        if((nval && code.toLowerCase().includes(nval)) || inv[code].name.toLowerCase().includes(val)) {
            matches.push({ code: code, name: inv[code].name, qty: inv[code].qty });
        }
    });

    if(matches.length > 0) {
        listDiv.style.display = 'block';
        matches.slice(0, 40).forEach(m => {
            const div = document.createElement('div');
            let qtyInd = m.qty !== undefined ? ` <small style="color:#999;">(${m.qty})</small>` : '';
            div.innerHTML = `<span>${escHtml(m.name)} - <span style="color:#888;">${escHtml(m.code)}</span>${qtyInd}</span>`;
            div.onmousedown = function() {
                inputElem.value = m.code;
                document.getElementById('empInvName').value = m.name;
                listDiv.style.display = 'none';
                document.getElementById('empInvQty').focus();
            };
            listDiv.appendChild(div);
        });
    } else { listDiv.style.display = 'none'; document.getElementById('empInvName').value = ''; }
}

function saveEmpInventoryQty() {
    const rawCode = document.getElementById('empInvCode').value.trim(); const qtyVal = document.getElementById('empInvQty').value.trim(); const qty = qtyVal === "" ? 0 : parseFloat(qtyVal);
    if(!rawCode) return alert("تکایە بارکۆد یان ناوی کاڵا لێبدە!"); if(!(qty > 0)) return alert("تکایە بڕی هاتووی دروست بنووسە!");
    let inv = getInventory(); const code = findInvKey(inv, rawCode);
    if(!code) return alert("ئەم کاڵایە لە کۆگادا نییە (" + normCode(rawCode) + ")! تکایە بەڕێوەبەر ئاگادار بکەرەوە بۆ ناساندنی کاڵاکە.");
    document.getElementById('empInvCode').value = code;
    inv[code].qty = (inv[code].qty || 0) + qty; saveInventory(inv);
    document.getElementById('empInvCode').value = ''; document.getElementById('empInvName').value = ''; document.getElementById('empInvQty').value = ''; document.getElementById('empInvCode').style.borderColor = 'var(--border-color)';
    alert("بڕی کاڵاکە سەرکەوتوویانە خرایە سەر مەخزەن!");
}

// --- ئۆفەرەکان ---
function searchForOffer(inputElem) {
    const val = inputElem.value.trim().toLowerCase();
    const listDiv = document.getElementById('offerAutocompleteList');
    listDiv.innerHTML = '';
    if(!val) { listDiv.style.display = 'none'; return; }

    const inv = getInventory(); let matches = [];
    // بارکۆدی تەواو → ڕاستەوخۆ دەچێتە لیستی ئۆفەر
    const exact = findInvKey(inv, inputElem.value);
    if (exact) {
        addToOffers(exact);
        inputElem.value = '';
        listDiv.style.display = 'none';
        if (window.showToast) showToast('«' + inv[exact].name + '» خرایە لیستی ئۆفەرەکان');
        return;
    }
    const nval = normCode(val);
    Object.keys(inv).forEach(code => {
        if((nval && code.toLowerCase().includes(nval)) || inv[code].name.toLowerCase().includes(val)) {
            matches.push({ code: code, name: inv[code].name, sellPrice: inv[code].sellPrice, discount: inv[code].discount });
        }
    });

    if(matches.length > 0) {
        listDiv.style.display = 'block';
        matches.forEach(m => {
            const div = document.createElement('div');
            div.innerHTML = `<span>${escHtml(m.name)} - <span style="color:#888;">${escHtml(m.code)}</span></span> <span style="color:var(--success);">${m.sellPrice.toLocaleString()}</span>`;
            div.onmousedown = function() {
                addToOffers(m.code);
                inputElem.value = '';
                listDiv.style.display = 'none';
                inputElem.focus();
            };
            listDiv.appendChild(div);
        });
    } else { listDiv.style.display = 'none'; }
}

function addToOffers(code) {
    let inv = getInventory();
    let globalDisc = parseFloat(document.getElementById('globalDiscountPercent').value) || 0;
    if(inv[code]) {
        inv[code].discount = globalDisc;
        saveInventory(inv);
        renderOffersTable();
    }
}

function updateOfferDiscount(code, inputElem) {
    let inv = getInventory();
    let newDisc = parseFloat(inputElem.value) || 0;
    if(inv[code]) {
        inv[code].discount = newDisc;
        saveInventory(inv);
        renderOffersTable(); 
    }
}

function removeFromOffers(code) {
    let inv = getInventory();
    if(inv[code]) {
        inv[code].discount = 0;
        saveInventory(inv);
        renderOffersTable();
    }
}

function renderOffersTable() {
    const inv = getInventory();
    const tbody = document.getElementById('offersTableBody');
    if(!tbody) return;
    tbody.innerHTML = '';
    let count = 0;

    Object.keys(inv).forEach(code => {
        const item = inv[code];
        if(item.discount && item.discount > 0) {
            count++;
            let newPrice = item.sellPrice - (item.sellPrice * item.discount / 100);
            
            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td style="font-weight:bold; color:var(--primary);">${escHtml(item.name)}</td>
                <td style="text-decoration:line-through; color:var(--danger);">${item.sellPrice.toLocaleString()}</td>
                <td>
                    <div style="display:flex; align-items:center; justify-content:center; gap:5px;">
                        <input type="number" value="${item.discount}" style="width:60px; padding:6px; border:2px solid var(--warning); border-radius:6px; text-align:center; font-weight:bold;" onchange="updateOfferDiscount(${jsArg(code)}, this)">
                        <span>%</span>
                    </div>
                </td>
                <td style="color:var(--success); font-weight:bold; font-size:16px;">${newPrice.toLocaleString()}</td>
                <td><button onclick="removeFromOffers(${jsArg(code)})" class="btn-delete-row">🗑️</button></td>
            `;
            tbody.appendChild(tr);
        }
    });

    if(count === 0) {
        tbody.innerHTML = '<tr><td colspan="5" style="color:#999; padding:20px;">هیچ کاڵایەک لە لیستی ئۆفەرەکاندا نییە.</td></tr>';
    }
}

// پڕکردنەوەی خانەکانی دەستە (کارتۆن) لە فۆڕمی کۆگا
function fillCartonFields(item) {
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    set('invCartonCode', item && item.packCode ? item.packCode : '');
    set('invPacksPerCarton', item && item.packRatio ? item.packRatio : 10);
    set('invCartonBuy', item && item.packBuyPrice > 0 ? item.packBuyPrice.toLocaleString('en-US') : '');
    set('invCartonSell', item && item.packSellPrice > 0 ? item.packSellPrice.toLocaleString('en-US') : '');
}

function autoFillInventory(val) {
    const inv = getInventory(); const code = findInvKey(inv, val);
    if(code) {
        // ئەگەر بە ژمارەی کوردی یان شێوەیەکی تر نووسرابوو، کۆدە پاشەکەوتکراوەکە دادەنرێت (کاڵای دووبارە دروست نابێت)
        if (document.getElementById('invCode').value !== code) document.getElementById('invCode').value = code;
        document.getElementById('invName').value = inv[code].name;
        document.getElementById('invBuy').value = inv[code].buyPrice > 0 ? inv[code].buyPrice.toLocaleString('en-US') : '';
        document.getElementById('invSell').value = inv[code].sellPrice > 0 ? inv[code].sellPrice.toLocaleString('en-US') : '';
        document.getElementById('invQty').value = '';
        fillCartonFields(inv[code]);
        document.getElementById('invCode').style.borderColor = 'var(--success)';
    } else {
        document.getElementById('invName').value = '';
        document.getElementById('invBuy').value = '';
        document.getElementById('invSell').value = '';
        document.getElementById('invQty').value = '';
        fillCartonFields(null);
        document.getElementById('invCode').style.borderColor = 'var(--border-color)';
    }
}

function saveInventoryItem() {
    const rawCode = normCode(document.getElementById('invCode').value);
    const name = document.getElementById('invName').value.trim();
    const buyPrice = unformat(document.getElementById('invBuy').value);
    const sellPrice = unformat(document.getElementById('invSell').value);
    const qtyVal = document.getElementById('invQty').value.trim();
    const qty = qtyVal === "" ? undefined : parseFloat(normCode(qtyVal));

    if(!name) return alert("تکایە ناوی کاڵا بنووسە!");
    if(!(sellPrice > 0)) return alert("تکایە نرخی فرۆشتن بە دروستی بنووسە!");
    if(qty !== undefined && isNaN(qty)) return alert("عەدەدەکە هەڵەیە!");

    let inv = getInventory();
    // ئەگەر هەمان بارکۆد بە شێوەیەکی تر پێشتر هەبوو، هەمان کاڵا نوێ دەکرێتەوە
    const finalCode = (rawCode && findInvKey(inv, rawCode)) || rawCode || ("كۆد_" + Date.now().toString().slice(-6));

    // بارکۆدی دەستە (کارتۆن)
    const cartonRaw = normCode((document.getElementById('invCartonCode') || {}).value || '');
    const ratioIn = parseInt(normCode((document.getElementById('invPacksPerCarton') || {}).value || ''), 10);
    const cartonBuy = unformat((document.getElementById('invCartonBuy') || {}).value || '');
    const cartonSell = unformat((document.getElementById('invCartonSell') || {}).value || '');
    if (cartonRaw) {
        if (codeKey(cartonRaw) === codeKey(finalCode)) return alert("کۆدی دەستە نابێت هەمان کۆدی پاکەت بێت!");
        const usedAsCode = findInvKey(inv, cartonRaw);
        const usedAsPack = findPackKey(inv, cartonRaw);
        if ((usedAsCode && usedAsCode !== finalCode) || (usedAsPack && usedAsPack !== finalCode)) return alert("ئەم کۆدی دەستەیە پێشتر بۆ کاڵایەکی تر بەکارهاتووە: " + inv[usedAsCode || usedAsPack].name);
    }
    if (rawCode) {
        const packOwner = findPackKey(inv, rawCode);
        if (packOwner && packOwner !== finalCode) return alert("ئەم بارکۆدە کۆدی دەستەی کاڵای «" + inv[packOwner].name + "»ـە!");
    }

    let newQty = qty;
    if (inv[finalCode] && inv[finalCode].qty !== undefined && qty !== undefined) newQty = inv[finalCode].qty + qty;
    // چاککراو: ئەگەر خانەی عەدەد بەتاڵ بوو، عەدەدی کۆن نەسڕێتەوە (پێشتر گۆڕینی نرخ عەدەدەکەی دەسڕییەوە)
    else if (inv[finalCode] && qty === undefined) newQty = inv[finalCode].qty;

    const old = inv[finalCode] || {};
    inv[finalCode] = Object.assign({}, old, {
        name: name,
        buyPrice: buyPrice,
        sellPrice: sellPrice,
        qty: newQty,
        discount: old.discount || 0,
        packCode: cartonRaw,
        packRatio: ratioIn > 1 ? ratioIn : (old.packRatio || 10),
        packSellPrice: cartonRaw ? (cartonSell > 0 ? cartonSell : (old.packSellPrice || 0)) : 0,
        packBuyPrice: cartonRaw ? (cartonBuy > 0 ? cartonBuy : (old.packBuyPrice || 0)) : 0
    });
    if (newQty === undefined) delete inv[finalCode].qty;
    saveInventory(inv);

    document.getElementById('invCode').value = '';
    document.getElementById('invName').value = '';
    document.getElementById('invBuy').value = '';
    document.getElementById('invSell').value = '';
    document.getElementById('invQty').value = '';
    fillCartonFields(null);
    document.getElementById('invCode').style.borderColor = 'var(--border-color)';
    
    alert("کاڵاکە بە سەرکەوتوویی ناسێنرا / نوێکرایەوە!");
}

function renderInventoryTable() {
    const inv = getInventory(); const tbody = document.getElementById('inventoryTableBody'); const searchInput = document.getElementById('searchInventoryInput'); const search = searchInput ? searchInput.value.trim().toLowerCase() : '';
    if(!tbody) return; tbody.innerHTML = '';
    Object.keys(inv).forEach(code => {
        const item = inv[code];
        if(code.toLowerCase().includes(search) || item.name.toLowerCase().includes(search)) {
            let qtyText = item.qty !== undefined ? item.qty : '-'; 
            let rowStyle = (item.qty !== undefined && item.qty <= itemLowLimit(item)) ? 'background-color: rgba(231,76,60,0.1);' : '';
            let discText = item.discount > 0 ? `<br><small style="color:white; background:var(--warning); padding:2px 6px; border-radius:4px; font-weight:bold; font-size:10px;">${item.discount}% داشکاندن</small>` : '';
            
            const tr = document.createElement('tr'); if(rowStyle) tr.style.cssText = rowStyle;
            tr.innerHTML = `<td style="font-weight:bold; cursor:pointer;" onclick="editInventoryItem(${jsArg(code)})">${escHtml(item.name)}${discText}</td><td style="font-size:11px; direction:ltr;">${escHtml(code)}</td><td style="color:var(--success); font-weight:bold;">${item.sellPrice.toLocaleString()}</td><td>${item.buyPrice.toLocaleString()}</td><td style="font-weight:bold;">${qtyText}</td><td style="display:flex; justify-content:center; gap:5px; border:none; padding-top:12px;"><button onclick="editInventoryItem(${jsArg(code)})" class="btn-delete-row" style="background-image:var(--grad-accent);">✏️</button><button onclick="deleteInventoryItem(${jsArg(code)})" class="btn-delete-row">🗑️</button></td>`;
            tbody.appendChild(tr);
        }
    });
    if(tbody.innerHTML === '') tbody.innerHTML = '<tr><td colspan="6" style="color:#999; padding:15px;">هیچ کاڵایەک نەدۆزرایەوە</td></tr>';
}

function editInventoryItem(code) {
    const inv = getInventory(); const item = inv[code];
    if (item) { 
        document.getElementById('invCode').value = code; 
        document.getElementById('invName').value = item.name; 
        document.getElementById('invBuy').value = item.buyPrice > 0 ? item.buyPrice.toLocaleString('en-US') : '';
        document.getElementById('invSell').value = item.sellPrice.toLocaleString('en-US');
        document.getElementById('invQty').value = '';
        fillCartonFields(item);
        document.getElementById('invCode').style.borderColor = 'var(--success)';
        window.scrollTo({ top: 0, behavior: 'smooth' }); 
    }
}
function deleteInventoryItem(code) { if(confirm("دڵنیای لە سڕینەوەی ئەم کاڵایە بە یەکجاری لە کۆگا؟")) { let inv = getInventory(); delete inv[code]; saveInventory(inv); } }

// --- لۆژیکی یەکخستن و فرۆشتن لە کاشێر (Auto-Merge) ---
function searchInventory(inputElem, tableType) {
    clearTimeout(typingTimer);
    const val = inputElem.value.trim().toLowerCase();
    const listDiv = inputElem.closest('td').querySelector('.item-autocomplete-list');
    const row = inputElem.closest('tr');
    const nameDisplay = row.querySelector('.item-name-input');
    
    listDiv.innerHTML = ''; 
    nameDisplay.value = ''; 
    inputElem.removeAttribute('data-item-name'); 
    row.setAttribute('data-buy-price', '0'); 
    row.setAttribute('data-multiplier', '1'); 
    row.setAttribute('data-is-pack', 'false');
    row.querySelector('.price').value = '';
    
    const tableResp = inputElem.closest('.table-responsive'); if(tableResp) tableResp.style.overflowX = 'visible';
    if(!val) { listDiv.style.display = 'none'; calculateAllSales(); return; }

    const inv = getInventory();
    const nval = normCode(val);
    const packOf = item => {
        const mult = item.packRatio || 10;
        return { mult: mult, sell: item.packSellPrice || (item.sellPrice * mult), buy: item.packBuyPrice || ((item.buyPrice || 0) * mult) };
    };

    // ١. بارکۆدی پاکەت → ٢. بارکۆدی دەستە → ٣. ناوی تەواو
    let exactMatchCode = findInvKey(inv, inputElem.value);
    let isPackMatch = false;
    let byCode = !!exactMatchCode;
    if (!exactMatchCode) { const pk = findPackKey(inv, inputElem.value); if (pk) { exactMatchCode = pk; isPackMatch = true; byCode = true; } }
    if (!exactMatchCode) exactMatchCode = Object.keys(inv).find(c => inv[c].name.toLowerCase() === val) || null;

    let matches = [];
    Object.keys(inv).forEach(code => {
        if (code === exactMatchCode) return;
        let item = inv[code];
        if((nval && code.toLowerCase().includes(nval)) || item.name.toLowerCase().includes(val)) {
            matches.push({ code: code, name: item.name, sellPrice: item.sellPrice, buyPrice: item.buyPrice, qty: item.qty, discount: item.discount, isPack: false, multiplier: 1 });
        }
        if(item.packCode && nval && item.packCode.toLowerCase().includes(nval)) {
            const p = packOf(item);
            matches.push({ code: code, packCode: item.packCode, name: item.name + " (دەستە)", sellPrice: p.sell, buyPrice: p.buy, qty: Math.floor((item.qty || 0) / p.mult), discount: 0, isPack: true, multiplier: p.mult });
        }
    });

    if(exactMatchCode) {
        let m = inv[exactMatchCode];
        if(isPackMatch) {
            const p = packOf(m);
            inputElem.value = m.packCode;
            previewMatch(inputElem, m.packCode, m.name, p.sell, p.buy, 0, tableType, true, p.mult);
        } else {
            if (byCode) inputElem.value = exactMatchCode; // هەمان شێوەی کۆدی پاشەکەوتکراو (بۆ کەمکردنەوەی عەدەد لە مەخزەن)
            previewMatch(inputElem, exactMatchCode, m.name, m.sellPrice, m.buyPrice, m.discount, tableType, false, 1);
        }
        listDiv.style.display = 'none';
        // ئەگەر کۆدێکی درێژتر هەیە کە بەم کۆدە دەست پێدەکات (نموونە: 1 و 10)، چاوەڕێی Enter بکە
        const typedKey = codeKey(inputElem.value);
        const longerExists = byCode
            ? Object.keys(inv).some(c => (c !== exactMatchCode && codeKey(c).startsWith(typedKey)) || (inv[c].packCode && codeKey(inv[c].packCode) !== typedKey && codeKey(inv[c].packCode).startsWith(typedKey)))
            : Object.keys(inv).some(c => c !== exactMatchCode && inv[c].name.toLowerCase().startsWith(val));
        if(document.activeElement === inputElem && !longerExists) {
            handleItemChange(inputElem);
        }
    } else if(matches.length > 0) {
        listDiv.style.display = 'block';
        matches.slice(0, 40).forEach(m => {
            const div = document.createElement('div'); 
            let qtyInd = m.qty !== undefined ? ` <small style="color:#999;">(${m.qty})</small>` : '';
            let priceHtml = `<span style="color:var(--success);">${m.sellPrice.toLocaleString()}</span>`;
            if(m.discount > 0 && !m.isPack) {
                let newPrice = m.sellPrice - (m.sellPrice * m.discount / 100);
                priceHtml = `<span style="color:var(--danger); text-decoration:line-through; font-size:11px;">${m.sellPrice.toLocaleString()}</span> <span style="color:var(--success); font-weight:bold;">${newPrice.toLocaleString()}</span>`;
            }
            div.innerHTML = `<span>${escHtml(m.name)} - <span style="color:#888;">${escHtml(m.isPack ? m.packCode : m.code)}</span>${qtyInd}</span> <div>${priceHtml}</div>`;
            div.onmousedown = function() {
                inputElem.value = m.isPack ? m.packCode : m.code; 
                previewMatch(inputElem, inputElem.value, m.name, m.sellPrice, m.buyPrice, m.discount, tableType, m.isPack, m.multiplier); 
                listDiv.style.display = 'none';
                finalizeRowAndAddNext(inputElem, tableType);
            };
            listDiv.appendChild(div);
        });
    } else { listDiv.style.display = 'none'; }
}

function previewMatch(inputElem, code, name, sellPrice, buyPrice, discount, tableType, isPack = false, multiplier = 1) {
    const row = inputElem.closest('tr'); const nameDisplay = row.querySelector('.item-name-input');
    
    let actualSellPrice = sellPrice;
    let displayName = isPack ? `${name} (دەستە)` : name;
    
    if(discount > 0 && !isPack) {
        actualSellPrice = sellPrice - (sellPrice * discount / 100);
        displayName = `${name} (${discount}% داشکاندن)`;
    }
    
    nameDisplay.value = displayName; 
    inputElem.setAttribute('data-item-name', displayName); 
    row.querySelector('.price').value = actualSellPrice.toLocaleString('en-US');
    row.setAttribute('data-buy-price', buyPrice || 0); 
    row.setAttribute('data-multiplier', multiplier);
    row.setAttribute('data-is-pack', isPack ? 'true' : 'false');
    
    if (tableType === 'sales') calculateAllSales(); else calculateAllCompare();
}

function handleItemInputKey(event, inputElem) {
    if(event.key === 'Enter') {
        event.preventDefault(); const tableType = inputElem.closest('table').id.includes('Sales') ? 'sales' : 'compare';
        if (inputElem.value.trim() === '') return;
        if (tableType === 'sales' && !inputElem.getAttribute('data-item-name')) {
            // یەکەم پێشنیار هەڵبژێرە، ئەگەر نەبوو ئاگادار بکەرەوە کە کاڵاکە نییە
            const first = inputElem.closest('td').querySelector('.item-autocomplete-list > div');
            if (first) { first.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); return; }
            notifyCodeNotFound(inputElem);
            return;
        }
        finalizeRowAndAddNext(inputElem, tableType);
    }
}

// بارکۆدێک کە لە کۆگادا نییە: ئاگادارکردنەوەی ڕوون لەگەڵ کۆدەکە
function notifyCodeNotFound(inputElem) {
    const code = normCode(inputElem.value);
    const html = `<div class="sa-line">ئەم کۆدە لە کۆگادا نەدۆزرایەوە:<br><span class="sa-num" dir="ltr">${escHtml(code)}</span></div>` +
        `<div class="sa-hint">دڵنیابە کە کاڵاکە لە «بەڕێوەبردنی کۆگا» بە هەمان بارکۆد ناسێنراوە.</div>` +
        `<button type="button" class="btn btn-add" style="width:100%; margin-top:10px;" onclick="defineScannedItem(${jsArg(code)})">➕ ناساندنی ئەم کاڵایە</button>`;
    if (typeof showSaleAlert === 'function') showSaleAlert('warn', 'کاڵاکە نەدۆزرایەوە', html);
    else alert('ئەم کۆدە لە کۆگادا نییە: ' + code);
    inputElem.select();
}
function defineScannedItem(code) {
    const m = document.getElementById('saleAlertModal'); if (m) m.classList.remove('show');
    switchTab('tab-inventory');
    const tab = document.getElementById('tab-inventory');
    if (!tab || !tab.classList.contains('active')) return;
    document.getElementById('invCode').value = code;
    autoFillInventory(code);
    setTimeout(() => document.getElementById('invName').focus(), 100);
}

function handleItemChange(inputElem) {
    setTimeout(() => {
        const tableType = inputElem.closest('table').id.includes('Sales') ? 'sales' : 'compare';
        if (inputElem.getAttribute('data-item-name')) finalizeRowAndAddNext(inputElem, tableType);
    }, 50);
}

// --- یەکخستنی کاڵاکان لە کاتی دووبارە سکانکردندا (Auto-Merge) ---
function finalizeRowAndAddNext(inputElem, tableType) {
    const row = inputElem.closest('tr');
    const codeVal = inputElem.value.trim();
    const isPackAttr = row.getAttribute('data-is-pack') === 'true';

    if (tableType === 'sales' && codeVal !== '') {
        const allRows = Array.from(document.querySelectorAll('#itemsBodySales tr'));
        const currentIndex = allRows.indexOf(row);
        let existingRow = null;

        for (let i = 0; i < allRows.length; i++) {
            if (i === currentIndex) continue;
            let otherCodeInput = allRows[i].querySelector('.item-code-input');
            let otherIsPack = allRows[i].getAttribute('data-is-pack') === 'true';
            if (otherCodeInput && otherCodeInput.value.trim().toLowerCase() === codeVal.toLowerCase() && otherIsPack === isPackAttr) {
                existingRow = allRows[i];
                break;
            }
        }

        if (existingRow) {
            let curQtyInput = row.querySelector('.qty');
            let addedQty = unformat(curQtyInput.value) || 1;
            
            let targetQtyInput = existingRow.querySelector('.qty');
            let targetQty = unformat(targetQtyInput.value) || 1;
            targetQtyInput.value = (targetQty + addedQty).toLocaleString('en-US');

            inputElem.value = '';
            row.querySelector('.item-name-input').value = '';
            inputElem.removeAttribute('data-item-name');
            row.querySelector('.qty').value = '';
            row.querySelector('.price').value = '';
            row.querySelector('.row-total').value = '';
            row.setAttribute('data-buy-price', '0');
            row.setAttribute('data-multiplier', '1');
            row.setAttribute('data-is-pack', 'false');

            calculateAllSales();
            inputElem.focus();
            return;
        }
    }

    const qtyInput = row.querySelector('.qty');
    if(!qtyInput.value) qtyInput.value = "1";
    
    if (tableType === 'sales') calculateAllSales(); else calculateAllCompare();

    const tbody = row.closest('tbody'); const allRows = tbody.querySelectorAll('tr');
    if(row === allRows[allRows.length - 1]) {
        if(tableType === 'sales') addRowSales(); else addRowCompare();
    } else {
        const nextRow = allRows[Array.from(allRows).indexOf(row) + 1];
        if(nextRow) {
            let nextInput = tableType === 'sales' ? nextRow.querySelector('.item-code-input') : nextRow.querySelector('.item-name-input');
            if (nextInput) nextInput.focus();
        }
    }
}

function updateRowNumbersSales() { document.querySelectorAll('#itemsBodySales tr').forEach((row, index) => { row.querySelector('.row-num-cell').innerText = index + 1; }); }

function addRowSales() {
    const tbody = document.getElementById('itemsBodySales'); const tr = document.createElement('tr'); tr.setAttribute('data-buy-price', '0'); tr.setAttribute('data-multiplier', '1'); tr.setAttribute('data-is-pack', 'false');
    tr.innerHTML = `
        <td class="row-num-cell"></td>
        <td>
            <div class="input-with-btn" style="position:relative;">
                <input type="text" class="item-code-input" placeholder="کۆد..." oninput="searchInventory(this, 'sales')" onkeydown="handleItemInputKey(event, this)" onchange="handleItemChange(this)" autocomplete="off" style="border-color: var(--accent); font-weight:bold;">
                <button class="btn-camera" onclick="openScanner(this)" style="padding: 0 8px;">📷</button>
                <div class="item-autocomplete-list"></div>
            </div>
        </td>
        <td><input type="text" class="item-name-input" readonly placeholder="..." style="background: var(--input-bg); font-weight: bold; color: var(--success); text-align: center; border: 1px dashed var(--border-color); pointer-events: none;"></td>
        <td><input type="text" class="qty format-num" placeholder="١" inputmode="decimal" oninput="calculateAllSales()"></td>
        <td><input type="text" class="price format-num" placeholder="نرخ" inputmode="decimal" oninput="calculateAllSales()"></td>
        <td><input type="text" class="row-total" placeholder="٠" readonly></td>
        <td><button class="btn-delete-row" onclick="deleteSpecificRowSales(this)">🗑️</button></td>`;
    tbody.appendChild(tr); updateRowNumbersSales();
    setTimeout(() => tr.querySelector('.item-code-input').focus(), 50);
}

function deleteSpecificRowSales(btnElem) {
    const row = btnElem.closest('tr'); const itemVal = row.querySelector('.item-code-input').value.trim(); const priceVal = unformat(row.querySelector('.price').value);
    if(itemVal !== "" || priceVal > 0) if(!confirm("⚠️ دڵنیای لە سڕینەوەی ئەم کاڵایە لە وەسڵەکە؟")) return;
    const rowsCount = document.querySelectorAll('#itemsBodySales tr').length;
    if(rowsCount > 1) { row.remove(); updateRowNumbersSales(); calculateAllSales(); }
    else { row.querySelector('.item-code-input').value = ''; row.querySelector('.item-name-input').value = ''; row.querySelector('.item-code-input').removeAttribute('data-item-name'); row.querySelector('.qty').value = ''; row.querySelector('.price').value = ''; row.querySelector('.row-total').value = ''; row.setAttribute('data-buy-price', '0'); row.setAttribute('data-multiplier', '1'); row.setAttribute('data-is-pack', 'false'); calculateAllSales(); }
}

function calculateAllSales() {
    let subTotal = 0; const rateInput = unformat(document.getElementById('dollarRateSales').value) || 150000;
    document.querySelectorAll('#itemsBodySales tr').forEach(row => {
        let qtyStr = row.querySelector('.qty').value; const qty = qtyStr === "" ? 1 : unformat(qtyStr); const price = unformat(row.querySelector('.price').value); const total = qty * price;
        row.querySelector('.row-total').value = total > 0 ? total.toLocaleString() : ""; subTotal += total;
    });
    let discountVal = unformat(document.getElementById('discountValueSales').value); let grandTotal = subTotal - discountVal; if(grandTotal < 0) grandTotal = 0; 
    document.getElementById('mainCurrencySymbolSales').innerText = 'دینار'; document.getElementById('convertedCurrencySymbolSales').innerText = 'دۆلار';
    document.getElementById('grandTotalSales').innerText = grandTotal.toLocaleString(); document.getElementById('convertedTotalSales').innerText = (grandTotal / (rateInput/100)).toFixed(2);
}

function convertUsdToIqdSales() {
    const usd = unformat(document.getElementById('calcUSDSales').value); const rate = (unformat(document.getElementById('dollarRateSales').value) || 150000) / 100;
    document.getElementById('resIQDSales').innerText = (usd * rate > 0 ? (usd * rate).toLocaleString() : "0") + " دینار";
}

function convertIqdToUsdSales() {
    const iqd = unformat(document.getElementById('calcIQDSales').value); const rate = (unformat(document.getElementById('dollarRateSales').value) || 150000) / 100;
    document.getElementById('resUSDSales').innerText = (rate > 0 ? (iqd / rate).toFixed(2) : "0") + " دۆلار";
}

function clearSalesAfterPrint() { document.getElementById('itemsBodySales').innerHTML = ''; addRowSales(); document.getElementById('grandTotalSales').innerText = '0'; document.getElementById('convertedTotalSales').innerText = '0'; document.getElementById('receiptNoteSales').value = ''; document.getElementById('discountValueSales').value = ''; isSaleProcessed = false; closeModal(); }
function clearAllSales() { if(confirm("⚠️ دڵنیای لە پاککردنەوەی هەموو خشتەی فرۆشتنەکە؟")) { document.getElementById('itemsBodySales').innerHTML = ''; addRowSales(); document.getElementById('grandTotalSales').innerText = '0'; document.getElementById('convertedTotalSales').innerText = '0'; document.getElementById('receiptNoteSales').value = ''; document.getElementById('discountValueSales').value = ''; isSaleProcessed = false; } }

function processSale() {
    if(isSaleProcessed) { openSalesReceiptModal(0, true, true); return; }
    const grandTotalRaw = unformat(document.getElementById('grandTotalSales').innerText); 
    let subTotal = 0; let items = []; let totalProfit = 0; let inv = getInventory(); let inventoryUpdated = false; let stockWarnings = [];
    
    document.querySelectorAll('#itemsBodySales tr').forEach(row => {
        const price = unformat(row.querySelector('.price').value);
        if(price > 0) {
            let inputElem = row.querySelector('.item-code-input'); 
            let nameElem = row.querySelector('.item-name-input'); 
            let itemName = inputElem.getAttribute('data-item-name') || nameElem.value || "کاڵای نەناسراو"; 
            let qtyStr = row.querySelector('.qty').value; 
            let qty = qtyStr === "" ? 1 : unformat(qtyStr); 
            let buyPrice = parseFloat(row.getAttribute('data-buy-price')) || 0;
            let multiplier = parseFloat(row.getAttribute('data-multiplier')) || 1;
            
            let itemTotal = qty * price; 
            let itemProfit = (price - buyPrice) * qty; 
            let baseDeductQty = qty * multiplier;

            let cleanKeyName = itemName.replace(' (گەڕاوە)', '').replace(' (دەستە)', '').replace(/\s*\([٠-٩0-9]+%\s*داشکاندن\)/, '').trim();

            if (isReturnMode) {
                subTotal -= itemTotal; 
                totalProfit -= itemProfit;
                items.push({ name: itemName + " (گەڕاوە)", qty: qty, price: price, total: -itemTotal, profit: -itemProfit });
                let itemKey = Object.keys(inv).find(k => inv[k].name === cleanKeyName || k === inputElem.value || inv[k].packCode === inputElem.value);
                if (itemKey && inv[itemKey].qty !== undefined) { inv[itemKey].qty += baseDeductQty; inventoryUpdated = true; }
            } else {
                subTotal += itemTotal; 
                totalProfit += itemProfit;
                items.push({ name: itemName, qty: qty, price: price, total: itemTotal, profit: itemProfit });
                let itemKey = Object.keys(inv).find(k => inv[k].name === cleanKeyName || k === inputElem.value || inv[k].packCode === inputElem.value);
                if (itemKey && inv[itemKey].qty !== undefined) { 
                    if (inv[itemKey].qty < baseDeductQty) stockWarnings.push(cleanKeyName + ' (ماوە: ' + inv[itemKey].qty + ' | داواکراو: ' + baseDeductQty + ')');
                    inv[itemKey].qty -= baseDeductQty; 
                    if(inv[itemKey].qty < 0) inv[itemKey].qty = 0; 
                    inventoryUpdated = true; 
                }
            }
        }
    });
    
    if(items.length === 0) return alert("هیچ کاڵایەک داخڵ نەکراوە!");
    if(stockWarnings.length > 0 && !confirm("⚠️ ئەم کاڵایانە لە مەخزەندا بەشی ئەم بڕە ناکەن:\n" + stockWarnings.join("\n") + "\n\nدەتەوێت هەر بیفرۆشیت؟")) return;
    
    let discountVal = unformat(document.getElementById('discountValueSales').value); 
    if(!isReturnMode) {
        totalProfit -= discountVal;
    }
    
    let grandTotal = isReturnMode ? -grandTotalRaw : grandTotalRaw;
    const currencyName = 'دینار'; const now = new Date();
    
    const receipt = { 
        timestamp: now.getTime(), 
        date: now.toLocaleDateString('en-GB') + " | " + now.toLocaleTimeString('en-US', {hour:'2-digit', minute:'2-digit'}), 
        subTotal: subTotal, 
        discount: isReturnMode ? 0 : discountVal, 
        totalNum: grandTotal, 
        totalStr: grandTotal.toLocaleString() + " " + currencyName, 
        totalProfit: totalProfit, 
        currency: currencyName, 
        items: items, 
        note: document.getElementById('receiptNoteSales').value.trim(),
        isReturn: isReturnMode
    };
    
    let salesHistory = JSON.parse(localStorage.getItem('khalkhalanSalesData')) || []; 
    salesHistory.unshift(receipt); 
    if(salesHistory.length > 10000) salesHistory.pop(); 
    
    localStorage.setItem('khalkhalanSalesData', JSON.stringify(salesHistory));
    if(inventoryUpdated) { localStorage.setItem('khalkhalanInventory', JSON.stringify(inv)); renderInventoryTable(); checkLowStock(); }
    
    calculateGeneralStats(); 
    loadSalesHistory(); 
    isSaleProcessed = true; 
    
    playSaleBeep();
    const mainCont = document.getElementById('mainContainer');
    if(mainCont) {
        mainCont.classList.add('sale-success-flash');
        setTimeout(() => mainCont.classList.remove('sale-success-flash'), 300);
    }

    openSalesReceiptModal(0, true, true);
    
    if(isReturnMode) {
        toggleReturnMode();
    }
}

function loadSalesHistory() {
    const history = JSON.parse(localStorage.getItem('khalkhalanSalesData')) || [];
    const salesList = document.getElementById('dailySalesList');
    const returnsList = document.getElementById('dailyReturnsList');
    
    if(!salesList || !returnsList) return;
    salesList.innerHTML = '';
    returnsList.innerHTML = '';
    
    let now = new Date(); 
    let startOfDay = new Date(now); 
    startOfDay.setHours(0, 0, 0, 0);
    
    let todaysHistory = history.filter(rec => inToday(rec.timestamp));
    
    let saleCount = 1;
    let returnCount = 1;
    
    todaysHistory.slice(0, 100).forEach((rec) => { 
        const originalIdx = history.indexOf(rec);
        let timeStr = rec.date.split(' | ')[1] || rec.date;
        
        let tr = document.createElement('tr');
        tr.style.cursor = 'pointer';
        tr.style.borderBottom = '1px dashed var(--border-color)';
        tr.onclick = () => openSalesReceiptModal(originalIdx);
        
        if (rec.isReturn) {
            tr.innerHTML = `<td style="padding:6px;">${returnCount}</td><td style="padding:6px; direction:ltr;">${timeStr}</td><td style="padding:6px; color:var(--danger); font-weight:bold;">${Math.abs(rec.totalNum).toLocaleString()}</td>`;
            returnsList.appendChild(tr);
            returnCount++;
        } else {
            tr.innerHTML = `<td style="padding:6px;">${saleCount}</td><td style="padding:6px; direction:ltr;">${timeStr}</td><td style="padding:6px; color:var(--success); font-weight:bold;">${rec.totalNum.toLocaleString()}</td>`;
            salesList.appendChild(tr);
            saleCount++;
        }
    });

    if(saleCount === 1) salesList.innerHTML = '<tr><td colspan="3" style="padding:10px; color:#999;">هیچ نییە</td></tr>';
    if(returnCount === 1) returnsList.innerHTML = '<tr><td colspan="3" style="padding:10px; color:#999;">هیچ نییە</td></tr>';
}

function openSalesReceiptModal(index, autoPrint = false, isNewSale = false) {
    const history = JSON.parse(localStorage.getItem('khalkhalanSalesData')) || []; const rec = history[index]; if(!rec) return;
    let rows = '';
    rec.items.forEach(it => {
        let pStr = Math.abs(it.price).toLocaleString();
        let tStr = Math.abs(it.total).toLocaleString();
        rows += `<tr>
            <td style="border: 1px solid #000; padding: 4px 2px; word-break: break-word; white-space: normal; text-align: right;">${escHtml(it.name)}</td>
            <td style="border: 1px solid #000; padding: 4px 2px; text-align: center;">${it.qty}</td>
            <td style="border: 1px solid #000; padding: 4px 2px; text-align: center;">${pStr}</td>
            <td style="border: 1px solid #000; padding: 4px 2px; text-align: center;">${tStr}</td>
        </tr>`;
    });
    
    const noteHtml = rec.note ? `<div style="text-align:right; margin-bottom:10px; font-size:14px; border-top:1px dashed var(--border-color); padding-top:5px; color:var(--text-color);"><b>تێبینی:</b> ${escHtml(rec.note)}</div>` : '';
    const absTotal = Math.abs(rec.totalNum || 0); 
    const tafqeetText = numberToKurdishWords(absTotal) + " دینار"; 
    const tafqeetHtml = `<div class="tafqeet-text">تەنها: ${tafqeetText}</div>`;
    
    let totalsHtml = '';
    if (rec.discount && rec.discount > 0 && !rec.isReturn) {
        totalsHtml = `<div class="receipt-total" style="border:none; margin-top:10px; color:var(--text-color);">
            <div style="display:flex; justify-content:space-between; font-size:12px; margin-bottom:2px;"><span>پێش داشکاندن:</span> <span>${Math.abs(rec.subTotal || 0).toLocaleString()}</span></div>
            <div style="display:flex; justify-content:space-between; font-size:12px; font-weight:bold; margin-bottom:5px;"><span>داشکاندن:</span> <span>${rec.discount.toLocaleString()} -</span></div>
            <div style="display:flex; justify-content:space-between; font-size:16px; font-weight:bold; border-top:2px dashed var(--border-color); padding-top:5px;"><span>کۆی کۆتایی:</span> <span>${absTotal.toLocaleString()} دینار</span></div>
        </div>`;
    } else {
        totalsHtml = `<div class="receipt-total" style="color:var(--text-color);">کۆی گشتی: ${absTotal.toLocaleString()} دینار</div>`;
    }
    
    const titleText = rec.isReturn ? 'وەسڵی گەڕاندنەوە' : ' مارکێتی خاڵخاڵان';
    const titleColor = rec.isReturn ? 'color: var(--danger);' : '';

    document.getElementById('modalBody').innerHTML = `
        <div id="captureArea" class="receipt-print" dir="rtl">
            <h2 style="text-align:center; margin: 0 0 5px 0; ${titleColor}">${titleText}</h2>
            <p style="text-align:center; margin: 0 0 15px 0;">خاوەنی: محمد بێستوون<br>ناونیشان: چەمچەماڵ - ئەنفالەکان<br><span style="direction:ltr; display:inline-block; margin-top:5px;">${rec.date}</span></p>
            <table style="width: 100%; border-collapse: collapse; margin-bottom: 15px; table-layout: fixed;">
                <thead>
                    <tr>
                        <th style="width: 50%; border: 1px solid #000; padding: 4px 2px; text-align: right;">بابەت</th>
                        <th style="width: 12%; border: 1px solid #000; padding: 4px 2px;">بڕ</th>
                        <th style="width: 19%; border: 1px solid #000; padding: 4px 2px;">نرخ</th>
                        <th style="width: 19%; border: 1px solid #000; padding: 4px 2px;">کۆ</th>
                    </tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
            ${noteHtml}${totalsHtml}${tafqeetHtml}
        </div>`;
        
    const modalBtns = document.getElementById('modalBtns');
    modalBtns.innerHTML = `<button class="btn btn-print" onclick="window.print();">🖨️ پرێنتکردن</button><button class="btn btn-download" onclick="downloadReceiptImage()">📥 مۆبایل</button><button class="btn btn-close" onclick="${isNewSale ? 'clearSalesAfterPrint()' : 'closeModal()'}">${isNewSale ? 'داخستن و پاککردنەوە' : 'داخستن'}</button>`;
    document.getElementById('receiptModal').style.display = 'flex';
    if(autoPrint && isAutoPrintOn()) setTimeout(() => { window.print(); }, 500);
}

function closeModal() { const modal = document.getElementById('receiptModal'); if(modal) modal.style.display = 'none'; }

function downloadReceiptImage() {
    const target = document.getElementById('captureArea'); if(!target) return;
    html2canvas(target, { scale: 2, useCORS: true, backgroundColor: "#ffffff" }).then(canvas => { const link = document.createElement('a'); link.download = 'Khalkhalan_Receipt.png'; link.href = canvas.toDataURL('image/png'); link.click(); }).catch(err => alert("نەتوانرا وێنەکە دابەزێنرێت."));
}

// --- ئامار و قازانج ---
function renderStockOverview() {
    const tbody = document.getElementById('stockOverviewBody');
    if (!tbody) return;
    const inv = getInventory();
    const q = (document.getElementById('stockOverviewSearch') || { value: '' }).value.trim().toLowerCase();
    const maxRaw = (document.getElementById('stockMaxQty') || { value: '' }).value.trim();
    const maxQty = maxRaw === '' ? null : parseFloat(maxRaw);

    let total = 0, low = 0, zero = 0;
    const rows = [];
    Object.keys(inv).forEach(code => {
        const it = inv[code];
        total++;
        const qty = it.qty;
        if (qty !== undefined && qty <= 0) zero++;
        if (qty !== undefined && qty <= itemLowLimit(it)) low++;
        if (q && !((it.name || '').toLowerCase().includes(q) || code.toLowerCase().includes(q) || (it.packCode || '').toLowerCase().includes(q))) return;
        if (maxQty !== null && !isNaN(maxQty) && !(qty !== undefined && qty <= maxQty)) return;
        rows.push({ code: code, name: it.name || '', qty: qty, limit: itemLowLimit(it) });
    });

    // کەمترین بڕ لە سەرەوە، ئەوانەی بڕیان نەزانراوە لە کۆتایی
    rows.sort((a, b) => {
        const qa = a.qty === undefined ? Infinity : a.qty;
        const qb = b.qty === undefined ? Infinity : b.qty;
        return qa - qb;
    });

    const sum = document.getElementById('stockSummary');
    if (sum) sum.innerHTML = `📦 کۆی کاڵاکان: <b>${total}</b> &nbsp;|&nbsp; 🔴 کەم (گەیشتوونەتە سنوور): <b style="color:var(--danger);">${low}</b> &nbsp;|&nbsp; ❌ تەواوبوو: <b style="color:var(--danger);">${zero}</b>`;

    tbody.innerHTML = '';
    rows.forEach(r => {
        let status, color, bg = '';
        if (r.qty === undefined) { status = '— بڕ نەدانراوە'; color = '#999'; }
        else if (r.qty <= 0) { status = '❌ تەواو بووە'; color = 'var(--danger)'; bg = 'background-color: rgba(231,76,60,0.12);'; }
        else if (r.qty <= r.limit) { status = '🔴 کەمە'; color = 'var(--danger)'; bg = 'background-color: rgba(231,76,60,0.08);'; }
        else if (r.qty <= r.limit * 2) { status = '🟡 نزیکە'; color = 'var(--warning)'; }
        else { status = '🟢 باشە'; color = 'var(--success)'; }
        const tr = document.createElement('tr');
        if (bg) tr.style.cssText = bg;
        tr.innerHTML = `<td style="font-weight:bold;">${escHtml(r.name)}</td><td style="font-size:11px; direction:ltr;">${escHtml(r.code)}</td><td style="font-weight:bold; font-size:16px; color:${color};">${r.qty !== undefined ? r.qty : '-'}</td><td style="font-size:12px; font-weight:bold; color:${color};">${status}</td>`;
        tbody.appendChild(tr);
    });
    if (!rows.length) tbody.innerHTML = '<tr><td colspan="4" style="color:#999; padding:15px;">هیچ کاڵایەک نەدۆزرایەوە</td></tr>';
}

function calculateDeadStock() {
    const history = JSON.parse(localStorage.getItem('khalkhalanSalesData')) || [];
    const inv = getInventory();
    const thirtyDaysAgo = new Date().getTime() - (30 * 24 * 60 * 60 * 1000);

    let soldItemNames = new Set();
    history.forEach(rec => {
        if(rec.timestamp >= thirtyDaysAgo && !rec.isReturn) {
            rec.items.forEach(it => {
                let cleanName = it.name.replace(' (گەڕاوە)', '').replace(' (دەستە)', '').replace(/\s*\([٠-٩0-9]+%\s*داشکاندن\)/, '').trim();
                soldItemNames.add(cleanName);
            });
        }
    });

    const tbody = document.getElementById('deadStockTableBody');
    if(!tbody) return;
    tbody.innerHTML = '';
    let count = 0;

    Object.keys(inv).forEach(code => {
        const item = inv[code];
        if(item.qty > 0 && !soldItemNames.has(item.name.trim())) {
            count++;
            tbody.innerHTML += `<tr><td style="font-weight:bold;">${escHtml(item.name)}</td><td style="color:var(--danger); font-weight:bold;">${item.qty}</td></tr>`;
        }
    });

    if(count === 0) tbody.innerHTML = '<tr><td colspan="2" style="color:var(--success); padding:10px;">هیچ کاڵایەکی خەوتوو نییە!</td></tr>';
    document.getElementById('deadStockCount').innerText = count;
}

function calculatePeakHours() {
    const history = JSON.parse(localStorage.getItem('khalkhalanSalesData')) || [];
    const startOfDay = new Date();
    startOfDay.setHours(0,0,0,0);

    let hourCounts = {};
    history.forEach(rec => {
        if(inToday(rec.timestamp) && !rec.isReturn) {
            let d = new Date(rec.timestamp);
            let h = d.getHours();
            hourCounts[h] = (hourCounts[h] || 0) + 1;
        }
    });

    let maxHour = -1;
    let maxCount = 0;
    for(let h in hourCounts) {
        if(hourCounts[h] > maxCount) {
            maxCount = hourCounts[h];
            maxHour = parseInt(h);
        }
    }

    const peakDiv = document.getElementById('peakHourDisplay');
    if(!peakDiv) return;
    
    if(maxHour !== -1) {
        let nextHour = maxHour + 1;
        let formatHour = (hr) => {
            let ampm = hr >= 12 ? 'ئێوارە' : 'بەیانی';
            let h12 = hr % 12;
            h12 = h12 ? h12 : 12;
            return `${h12}:00 ${ampm}`;
        };
        peakDiv.innerHTML = `🔥 قەرەباڵغترین کات: <br><span style="font-size:18px; color:var(--danger); display:block; margin:5px 0;">${formatHour(maxHour)} بۆ ${formatHour(nextHour)}</span> (${maxCount} وەسڵ)`;
    } else {
        peakDiv.innerHTML = 'هێشتا هیچ فرۆشتنێک نەکراوە ئەمڕۆ.';
    }
}

function calculateGeneralStats() {
    const history = JSON.parse(localStorage.getItem('khalkhalanSalesData')) || []; 
    const expenses = JSON.parse(localStorage.getItem('khalkhalanExpenses')) || [];
    const now = new Date(); 
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime(); 
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const startOfYear = new Date(now.getFullYear(), 0, 1).getTime();
    
    let tRev = 0, tProf = 0, mRev = 0, mProf = 0, mExp = 0, yRev = 0, yProf = 0;
    history.forEach(rec => { 
        let val = rec.totalNum || 0; let prof = rec.totalProfit || 0; 
        if(inToday(rec.timestamp)) { tRev += val; tProf += prof; } 
        if(rec.timestamp >= startOfMonth) { mRev += val; mProf += prof; } 
        if(rec.timestamp >= startOfYear) { yRev += val; yProf += prof; } 
    });
    expenses.forEach(exp => { let amt = exp.amount || 0; if(exp.timestamp >= startOfMonth) mExp += amt; });
    
    if(document.getElementById('cardTodayRev')) document.getElementById('cardTodayRev').innerText = tRev.toLocaleString();
    if(document.getElementById('cardTodayProf')) document.getElementById('cardTodayProf').innerText = tProf.toLocaleString();
    if(document.getElementById('cardMonthRev')) document.getElementById('cardMonthRev').innerText = mRev.toLocaleString();
    if(document.getElementById('cardMonthProf')) document.getElementById('cardMonthProf').innerText = mProf.toLocaleString();
    if(document.getElementById('cardYearRev')) document.getElementById('cardYearRev').innerText = yRev.toLocaleString();
    if(document.getElementById('cardYearProf')) document.getElementById('cardYearProf').innerText = yProf.toLocaleString();
    if(document.getElementById('cardMonthExp')) document.getElementById('cardMonthExp').innerText = mExp.toLocaleString();
    
    let netProfit = mProf - mExp; 
    if(document.getElementById('cardMonthNet')) document.getElementById('cardMonthNet').innerText = netProfit.toLocaleString();
    if(document.getElementById('cardMonthNetWord')) document.getElementById('cardMonthNetWord').innerText = "تەنها: " + numberToKurdishWords(netProfit) + " دینار";
    
    const warningDiv = document.getElementById('negativeProfitWarning');
    if(warningDiv) warningDiv.innerHTML = netProfit < 0 ? `<div class="alert-warning">⚠️ ئاگاداربە! ئەم مانگە خەرجییەکانت لە خێرەکەت زیاتر بووە و زیانت کردووە بە بڕی ${Math.abs(netProfit).toLocaleString()} دینار.</div>` : '';
    
    calculateDeadStock();
    calculatePeakHours();
    renderStockOverview();
}

function filterStatsByTime() {
    const fDate = document.getElementById('filterDate').value; 
    const fMonth = document.getElementById('filterMonth').value; 
    const fYear = document.getElementById('filterYear').value; 
    const activeId = document.activeElement ? document.activeElement.id : '';
    
    if(activeId === 'filterDate') { document.getElementById('filterMonth').value = ''; document.getElementById('filterYear').value = ''; } 
    else if(activeId === 'filterMonth') { document.getElementById('filterDate').value = ''; document.getElementById('filterYear').value = ''; } 
    else if(activeId === 'filterYear') { document.getElementById('filterDate').value = ''; document.getElementById('filterMonth').value = ''; }
    
    const finalDate = document.getElementById('filterDate').value;
    const finalMonth = document.getElementById('filterMonth').value;
    const finalYear = document.getElementById('filterYear').value;
    
    const history = JSON.parse(localStorage.getItem('khalkhalanSalesData')) || []; 
    const expenses = JSON.parse(localStorage.getItem('khalkhalanExpenses')) || [];
    
    let totalSales = 0, salesProfit = 0, totalReturns = 0, returnsProfit = 0, totalExp = 0;
    let activeFilter = finalDate || finalMonth || finalYear;
    const resDiv = document.getElementById('timeStatResult'); 
    if(!resDiv) return;
    
    if(!activeFilter) return resDiv.innerHTML = '<span style="color: #999;">تکایە کاتێک هەڵبژێرە لە سەرەوە بۆ بینینی ئامارەکان...</span>';
    
    history.forEach(rec => {
        let d = new Date(rec.timestamp);
        let recYear = d.getFullYear().toString();
        let recMonthStr = `${recYear}-${(d.getMonth() + 1).toString().padStart(2, '0')}`;
        let recDateStr = `${recMonthStr}-${d.getDate().toString().padStart(2, '0')}`;
        
        if((finalDate && recDateStr === finalDate) || (finalMonth && recMonthStr === finalMonth) || (finalYear && recYear === finalYear)) { 
            if (rec.isReturn) {
                totalReturns += Math.abs(rec.totalNum || 0);
                returnsProfit += Math.abs(rec.totalProfit || 0);
            } else {
                totalSales += (rec.totalNum || 0); 
                salesProfit += (rec.totalProfit || 0); 
            }
        }
    });
    
    expenses.forEach(exp => {
        let d = new Date(exp.timestamp);
        let recYear = d.getFullYear().toString();
        let recMonthStr = `${recYear}-${(d.getMonth() + 1).toString().padStart(2, '0')}`;
        let recDateStr = `${recMonthStr}-${d.getDate().toString().padStart(2, '0')}`;
        
        if((finalDate && recDateStr === finalDate) || (finalMonth && recMonthStr === finalMonth) || (finalYear && recYear === finalYear)) { 
            totalExp += (exp.amount || 0);
        }
    });
    
    let netRev = totalSales - totalReturns;
    let netProf = salesProfit - returnsProfit;
    let finalNet = netProf - totalExp;
    
    let warn = finalNet < 0 ? `<div style="color:var(--danger); font-size:13px; margin-top:5px;">(⚠️ زیان: ${Math.abs(finalNet).toLocaleString()} دینار)</div>` : '';
    
    resDiv.innerHTML = `
        <div style="background:rgba(0,122,255,0.05); padding:15px; border-radius:8px; border:1px solid rgba(0,122,255,0.2);">
            <h4 style="margin:0 0 10px 0; color:var(--primary);">📊 ئاماری گشتی بازاڕ لە (<span dir="ltr">${activeFilter}</span>)</h4>
            <div style="display:flex; justify-content:space-between; font-size:15px; margin-bottom:8px; border-bottom:1px dashed #ccc; padding-bottom:5px;">
                <span>🛒 کۆی فرۆشراو:</span> <span style="color:var(--success); font-weight:bold;">${totalSales.toLocaleString()} دينار</span>
            </div>
            <div style="display:flex; justify-content:space-between; font-size:15px; margin-bottom:8px; border-bottom:1px dashed #ccc; padding-bottom:5px;">
                <span>🔄 کۆی گەڕاوە:</span> <span style="color:var(--danger); font-weight:bold;">${totalReturns.toLocaleString()} دينار</span>
            </div>
            <div style="display:flex; justify-content:space-between; font-size:15px; margin-bottom:8px; border-bottom:1px dashed #ccc; padding-bottom:5px;">
                <span>💰 سافی داهات:</span> <span style="color:var(--primary); font-weight:bold;">${netRev.toLocaleString()} دينار</span>
            </div>
            <div style="display:flex; justify-content:space-between; font-size:15px; margin-bottom:8px; border-bottom:1px dashed #ccc; padding-bottom:5px;">
                <span>📈 سافی قازانج:</span> <span style="color:var(--success); font-weight:bold;">${netProf.toLocaleString()} دينار</span>
            </div>
            <div style="display:flex; justify-content:space-between; font-size:15px; margin-bottom:8px; border-bottom:1px dashed #ccc; padding-bottom:5px;">
                <span>💸 خەرجییەکان:</span> <span style="color:var(--danger); font-weight:bold;">${totalExp.toLocaleString()} دینار</span>
            </div>
            <div style="text-align:center; font-size:18px; font-weight:bold; margin-top:15px; padding-top:10px; background:var(--container-bg); border-radius:6px; color:var(--accent);">
                🏆 خێری کۆتایی (سافی قازانج):<br> <span style="font-size:24px;">${finalNet.toLocaleString()} دینار</span>
                <div style="font-size:13px; font-weight:normal; color:#555; margin-top:5px;">تەنها: ${numberToKurdishWords(finalNet)} دینار</div>
                ${warn}
            </div>
        </div>
    `;
}

function showStatAutocomplete() {
    const val = document.getElementById('statSearchInput').value.trim().toLowerCase(); 
    const list = document.getElementById('statAutocompleteList'); list.innerHTML = '';
    if (!val) { list.style.display = 'none'; document.getElementById('itemStatFilterContainer').style.display = 'none'; calculateItemStats(); return; }

    // ئەگەر بارکۆدی تەواو بوو (کۆدی کاڵا یان کۆدی دەستە)، یەکسەر کاڵاکە هەڵبژێرە
    const invB = getInventory();
    const rawStat = document.getElementById('statSearchInput').value;
    const statKey = findInvKey(invB, rawStat) || findPackKey(invB, rawStat);
    if (statKey) {
        document.getElementById('statSearchInput').value = invB[statKey].name.trim();
        list.style.display = 'none';
        calculateItemStats();
        return;
    }
    
    const history = JSON.parse(localStorage.getItem('khalkhalanSalesData')) || []; 
    let itemNames = new Set();
    
    history.forEach(rec => { 
        rec.items.forEach(item => { 
            let cleanName = item.name.replace(' (گەڕاوە)', '').replace(' (دەستە)', '').replace(/\s*\([٠-٩0-9]+\%\s*داشکاندن\)/, '').trim();
            if(cleanName.toLowerCase().includes(val)) itemNames.add(cleanName); 
        }); 
    });
    
    // کاڵاکانی مەخزەنیش بخەرە لیستەکەوە (بە ناو یان کۆد)، تەنانەت ئەگەر هێشتا نەفرۆشرابن
    Object.keys(invB).forEach(c => {
        const it = invB[c];
        if ((it.name || '').toLowerCase().includes(val) || c.toLowerCase().includes(val) || (it.packCode || '').toLowerCase().includes(val)) itemNames.add((it.name || '').trim());
    });
    
    if (itemNames.size === 0) { list.style.display = 'none'; document.getElementById('itemStatFilterContainer').style.display = 'none'; calculateItemStats(); return; }
    
    list.style.display = 'block';
    itemNames.forEach(name => {
        const div = document.createElement('div'); div.className = 'autocomplete-item'; div.innerText = name;
        div.onmousedown = function() { 
            document.getElementById('statSearchInput').value = name; 
            list.style.display = 'none'; 
            calculateItemStats(); 
        }; 
        list.appendChild(div);
    }); 
}

function statSearchEnter() {
    const first = document.querySelector('#statAutocompleteList .autocomplete-item');
    if (first) {
        document.getElementById('statSearchInput').value = first.innerText;
        document.getElementById('statAutocompleteList').style.display = 'none';
        calculateItemStats();
    }
}

function calculateItemStats() {
    const query = document.getElementById('statSearchInput').value.trim().toLowerCase(); 
    const resArea = document.getElementById('statResultArea'); 
    const filterContainer = document.getElementById('itemStatFilterContainer');
    if(!resArea) return; 
    
    if(!query) { 
        filterContainer.style.display = 'none'; 
        resArea.innerHTML = '<span style="color: #999;">ئەنجامەکانی کاڵاکە لێرە دەردەکەون...</span>'; 
        return; 
    }
    
    filterContainer.style.display = 'block';
    const fDate = document.getElementById('itemFilterDate').value; const fMonth = document.getElementById('itemFilterMonth').value; const fYear = document.getElementById('itemFilterYear').value; const activeId = document.activeElement ? document.activeElement.id : '';
    if(activeId === 'itemFilterDate') { document.getElementById('itemFilterMonth').value = ''; document.getElementById('itemFilterYear').value = ''; } else if(activeId === 'itemFilterMonth') { document.getElementById('itemFilterDate').value = ''; document.getElementById('itemFilterYear').value = ''; } else if(activeId === 'itemFilterYear') { document.getElementById('itemFilterDate').value = ''; document.getElementById('itemFilterMonth').value = ''; }
    const finalDate = document.getElementById('itemFilterDate').value; const finalMonth = document.getElementById('itemFilterMonth').value; const finalYear = document.getElementById('itemFilterYear').value;
    const history = JSON.parse(localStorage.getItem('khalkhalanSalesData')) || [];
    
    let soldQty = 0, retQty = 0, netRev = 0, netProf = 0;
    let fSoldQty = 0, fRetQty = 0, fNetRev = 0, fNetProf = 0;
    let activeFilterName = finalDate || finalMonth || finalYear;
    
    history.forEach(receipt => {
        let d = new Date(receipt.timestamp);
        let recYear = d.getFullYear().toString();
        let recMonthStr = `${recYear}-${(d.getMonth() + 1).toString().padStart(2, '0')}`;
        let recDateStr = `${recMonthStr}-${d.getDate().toString().padStart(2, '0')}`;
        
        let matchDate = false; 
        if((finalDate && recDateStr === finalDate) || (finalMonth && recMonthStr === finalMonth) || (finalYear && recYear === finalYear)) {
            matchDate = true;
        }
        
        receipt.items.forEach(item => {
            let cleanName = item.name.replace(' (گەڕاوە)', '').replace(' (دەستە)', '').replace(/\s*\([٠-٩0-9]+\%\s*داشکاندن\)/, '').trim();
            if(cleanName.toLowerCase() === query) {
                if (receipt.isReturn) {
                    retQty += item.qty;
                    netRev += item.total; 
                    netProf += (item.profit || 0); 
                    if(matchDate && activeFilterName) { 
                        fRetQty += item.qty; 
                        fNetRev += item.total; 
                        fNetProf += (item.profit || 0); 
                    }
                } else {
                    soldQty += item.qty; 
                    netRev += item.total; 
                    netProf += (item.profit || 0);
                    if(matchDate && activeFilterName) { 
                        fSoldQty += item.qty; 
                        fNetRev += item.total; 
                        fNetProf += (item.profit || 0); 
                    }
                }
            }
        });
    });
    
    let netQty = soldQty - retQty;
    let fNetQty = fSoldQty - fRetQty;
    
    const invItem = Object.values(getInventory()).find(i => (i.name || '').trim().toLowerCase() === query);
    const stockHtml = invItem ? `<div style="background:rgba(20,184,166,0.08); border:1px solid var(--accent); padding:8px; border-radius:8px; margin-bottom:12px; text-align:center; font-weight:bold;">📦 مەوجوود لە مەخزەن: <span style="font-size:18px; color:${(invItem.qty !== undefined && invItem.qty <= itemLowLimit(invItem)) ? 'var(--danger)' : 'var(--success)'};">${invItem.qty !== undefined ? invItem.qty : '-'}</span> دانە</div>` : '';

    if(soldQty > 0 || retQty > 0) {
        let filterHtml = activeFilterName ? `<div style="background:rgba(243,156,18,0.05); padding:10px; border-radius:8px; margin-bottom:15px; border:1px solid rgba(243,156,18,0.3);"><h4 style="margin:0 0 5px 0; color:var(--warning);">📅 ئامار لە کاتی دیاریکراودا (<span dir="ltr">${activeFilterName}</span>):</h4><div style="display:flex; justify-content:space-between; font-size:14px; margin-bottom:5px;"><span>سافی فرۆشراو: <b style="color:var(--success);">${fNetQty}</b> دانە</span><span>(فرۆشراو: ${fSoldQty} / گەڕاوە: ${fRetQty})</span></div><div style="display:flex; justify-content:space-between; font-size:14px; margin-bottom:5px;"><span>سافی داهات: <b style="color:var(--success);">${fNetRev.toLocaleString()}</b> دینار</span><span>سافی قازانج: <b style="color:var(--primary);">${fNetProf.toLocaleString()}</b> دینار</span></div></div>` : `<div style="color:#999; font-size:13px; margin-bottom:15px;">کاتی دیاریکراو هەڵبژێرە بۆ بینینی ئامارەکەی</div>`;
        resArea.innerHTML = `<div style="text-align: right; width: 100%;"><h3 style="color: var(--success); text-align: center; margin-top: 0; border-bottom:1px dashed var(--success); padding-bottom:10px;">ئاماری کاڵا: <span style="color:var(--primary);">${escHtml(query)}</span></h3>${stockHtml}${filterHtml}<div style="background:rgba(44,62,80,0.05); padding:10px; border-radius:8px; border:1px solid rgba(44,62,80,0.2);"><h4 style="margin:0 0 5px 0; color:var(--primary);">📊 کۆی گشتی (لە سەرەتاوە تا ئێستا):</h4><p style="font-size: 15px; margin: 5px 0;">سافی فرۆشراوی گشتی: <span style="color: var(--success); font-size: 18px; font-weight: bold;">${netQty}</span> دانە</p><p style="font-size: 13px; margin: 5px 0; color:#888;">(فرۆشراو: ${soldQty} | گەڕاوە: ${retQty})</p><p style="font-size: 14px; margin: 5px 0; padding-top: 5px; border-top: 1px dashed var(--border-color);">سافی داهات: <span style="color: var(--primary); font-weight: bold;">${netRev.toLocaleString()}</span> دینار</p><p style="font-size: 14px; margin: 5px 0;">سافی قازانج: <span style="color: var(--success); font-weight: bold;">${netProf.toLocaleString()}</span> دینار</p></div></div>`;
    } else if (invItem) {
        resArea.innerHTML = `<div style="text-align: right; width: 100%;"><h3 style="color: var(--success); text-align: center; margin-top: 0; border-bottom:1px dashed var(--success); padding-bottom:10px;">ئاماری کاڵا: <span style="color:var(--primary);">${escHtml(query)}</span></h3>${stockHtml}<div style="text-align:center; color:#999;">ئەم کاڵایە هێشتا هیچ فرۆشتنێکی نییە.</div></div>`;
    } else { resArea.innerHTML = `<span style="color: var(--danger); font-size: 16px;">هیچ نەدۆزرایەوە. دڵنیابە ناوەکەت بەتەواوی ڕاست نووسیوە.</span>`; }
}

// --- بەراوردی وەسڵەکان ---
function updateRowNumbersCompare() { document.querySelectorAll('#itemsBody tr').forEach((row, index) => { row.querySelector('.row-num-cell').innerText = index + 1; }); }

function addRowCompare() {
    const tbody = document.getElementById('itemsBody'); const tr = document.createElement('tr');
    tr.innerHTML = `
        <td class="row-num-cell"></td>
        <td>
            <input type="text" class="item-name-input" placeholder="ناوی کاڵا..." style="background: var(--input-bg); font-weight: bold; color: var(--primary); text-align: center; border: 1px solid var(--border-color);">
        </td>
        <td><input type="text" class="qty format-num" placeholder="١" inputmode="decimal" oninput="calculateAllCompare()"></td>
        <td><input type="text" class="price format-num" placeholder="نرخ" inputmode="decimal" oninput="calculateAllCompare()" onkeydown="if(event.key==='Enter') addRowCompare()"></td>
        <td><input type="text" class="row-total" placeholder="٠" readonly></td>
        <td><button class="btn-delete-row" onclick="deleteSpecificRowCompare(this)">🗑️</button></td>`;
    tbody.appendChild(tr); updateRowNumbersCompare(); setTimeout(() => tr.querySelector('.item-name-input').focus(), 50);
}

function deleteSpecificRowCompare(btnElem) {
    const row = btnElem.closest('tr'); const rowsCount = document.querySelectorAll('#itemsBody tr').length;
    if(rowsCount > 1) { row.remove(); updateRowNumbersCompare(); calculateAllCompare(); }
    else { row.querySelector('.item-name-input').value = ''; row.querySelector('.qty').value = ''; row.querySelector('.price').value = ''; row.querySelector('.row-total').value = ''; calculateAllCompare(); }
}

function calculateAllCompare() {
    let grandTotal = 0; const rateInput = unformat(document.getElementById('dollarRate').value) || 150000; const currencyMode = document.querySelector('input[name="currencyMode"]:checked').value;
    document.getElementById('mainCurrencySymbol').innerText = currencyMode === 'IQD' ? 'دینار' : 'دۆلار'; document.getElementById('convertedCurrencySymbol').innerText = currencyMode === 'IQD' ? 'دۆلار' : 'دینار';
    document.querySelectorAll('#itemsBody tr').forEach(row => {
        let qtyStr = row.querySelector('.qty').value; const qty = qtyStr === "" ? 1 : unformat(qtyStr); const price = unformat(row.querySelector('.price').value); const total = qty * price;
        row.querySelector('.row-total').value = total > 0 ? total.toLocaleString() : ""; grandTotal += total;
    });
    document.getElementById('grandTotal').innerText = grandTotal.toLocaleString(); document.getElementById('convertedTotal').innerText = currencyMode === 'IQD' ? (grandTotal / (rateInput/100)).toFixed(2) : Math.round(grandTotal * (rateInput/100)).toLocaleString();
}

function convertUsdToIqdCompare() { const usd = unformat(document.getElementById('calcUSD').value); const rate = (unformat(document.getElementById('dollarRate').value) || 150000) / 100; document.getElementById('resIQD').innerText = (usd * rate > 0 ? (usd * rate).toLocaleString() : "0") + " دینار"; }
function convertIqdToUsdCompare() { const iqd = unformat(document.getElementById('calcIQD').value); const rate = (unformat(document.getElementById('dollarRate').value) || 150000) / 100; document.getElementById('resUSD').innerText = (rate > 0 ? (iqd / rate).toFixed(2) : "0") + " دۆلار"; }
function clearAllCompare() { if(confirm("⚠️ دڵنیای لە پاککردنەوەی ئەم وەسڵە؟")) { document.getElementById('itemsBody').innerHTML = ''; addRowCompare(); document.getElementById('grandTotal').innerText = '0'; document.getElementById('convertedTotal').innerText = '0'; document.getElementById('calcUSD').value = ''; document.getElementById('calcIQD').value = ''; document.getElementById('resIQD').innerText = '0 دینار'; document.getElementById('resUSD').innerText = '0 دۆلار'; document.getElementById('receiptNote').value = ''; } }

window.pendingCompareReceipt = null;

function previewCompareReceipt() {
    const grandTotal = document.getElementById('grandTotal').innerText; if(grandTotal === "0" || grandTotal === "") return alert("وەسڵەکە بەتاڵە!");
    let items = [];
    document.querySelectorAll('#itemsBody tr').forEach(row => {
        const price = unformat(row.querySelector('.price').value);
        if(price > 0) {
            let nameElem = row.querySelector('.item-name-input'); let itemName = nameElem.value || "کاڵا"; 
            let qtyStr = row.querySelector('.qty').value; items.push({ name: itemName, qty: qtyStr === "" ? "1" : qtyStr, price: price.toLocaleString(), total: row.querySelector('.row-total').value });
        }
    });
    const currencyName = document.getElementById('mainCurrencySymbol').innerText; const numValue = unformat(grandTotal);
    window.pendingCompareReceipt = { date: new Date().toLocaleDateString('en-GB') + " | " + new Date().toLocaleTimeString('en-US', {hour:'2-digit', minute:'2-digit'}), totalStr: grandTotal + " " + currencyName, tafqeet: numberToKurdishWords(numValue) + " " + currencyName, items: items, note: document.getElementById('receiptNote').value.trim() };
    let rows = '';
    window.pendingCompareReceipt.items.forEach(it => { rows += `<tr><td style="border: 1px solid #000; padding: 4px 2px; word-break: break-word; white-space: normal; text-align: right;">${escHtml(it.name)}</td><td style="border: 1px solid #000; padding: 4px 2px; text-align: center;">${it.qty}</td><td style="border: 1px solid #000; padding: 4px 2px; text-align: center;">${it.price}</td><td style="border: 1px solid #000; padding: 4px 2px; text-align: center;">${it.total}</td></tr>`; });
    const noteHtml = window.pendingCompareReceipt.note ? `<div style="text-align:right; margin-bottom:10px; font-size:14px; border-top:1px dashed var(--border-color); padding-top:5px; color:var(--text-color);"><b>تێبینی:</b> ${escHtml(window.pendingCompareReceipt.note)}</div>` : '';
    const tafqeetHtml = window.pendingCompareReceipt.tafqeet ? `<div class="tafqeet-text">تەنها: ${window.pendingCompareReceipt.tafqeet}</div>` : '';
    document.getElementById('modalBody').innerHTML = `<div id="captureArea" class="receipt-print" dir="rtl"><h3 style="text-align:center; color:var(--danger); margin-top:0; border-bottom:2px dashed var(--danger); padding-bottom:10px;">⚠️ پێداچوونەوەی وەسڵ ⚠️</h3><h2 style="text-align:center; margin: 0 0 5px 0;">  مارکێتی خاڵخاڵان</h2><p style="text-align:center; margin: 0 0 15px 0;">خاوەنی: محمد بێستوون  <br>ناونیشان: چەمچەماڵ - ئەنفالەکان<br><span style="direction:ltr; display:inline-block; margin-top:5px;">${window.pendingCompareReceipt.date}</span></p><table style="width: 100%; border-collapse: collapse; margin-bottom: 15px; table-layout: fixed;"><thead><tr><th style="width: 50%; border: 1px solid #000; padding: 4px 2px; text-align: right;">بابەت</th><th style="width: 15%; border: 1px solid #000; padding: 4px 2px;">بڕ</th><th style="width: 17.5%; border: 1px solid #000; padding: 4px 2px;">نرخ</th><th style="width: 17.5%; border: 1px solid #000; padding: 4px 2px;">کۆ</th></tr></thead><tbody>${rows}</tbody></table>${noteHtml}<div class="receipt-total" style="color:var(--text-color);">کۆی گشتی: ${window.pendingCompareReceipt.totalStr}</div>${tafqeetHtml}</div>`;
    document.getElementById('modalBtns').innerHTML = `<button class="btn btn-save" style="flex:2;" onclick="confirmSaveCompareReceipt()">💾 پاشەکەوتکردنی یەکجاری</button><button class="btn btn-close" style="flex:1;" onclick="closeModal()">❌ پەشیمانبوونەوە</button>`;
    document.getElementById('receiptModal').style.display = 'flex';
}

function confirmSaveCompareReceipt() {
    if(!window.pendingCompareReceipt) return;
    let history = JSON.parse(localStorage.getItem('khalkhalanFull')) || []; history.unshift(window.pendingCompareReceipt); if(history.length > 100) history.pop(); 
    localStorage.setItem('khalkhalanFull', JSON.stringify(history)); loadHistory();
    document.getElementById('itemsBody').innerHTML = ''; addRowCompare(); document.getElementById('grandTotal').innerText = '0'; document.getElementById('convertedTotal').innerText = '0'; document.getElementById('calcUSD').value = ''; document.getElementById('calcIQD').value = ''; document.getElementById('resIQD').innerText = '0 دینار'; document.getElementById('resUSD').innerText = '0 دۆلار'; document.getElementById('receiptNote').value = ''; window.pendingCompareReceipt = null; closeModal(); alert("بە سەرکەوتوویی پاشەکەوت کرا!");
}

function loadHistory() {
    const list = document.getElementById('historyList'); list.innerHTML = ''; const history = JSON.parse(localStorage.getItem('khalkhalanFull')) || [];
    if(history.length === 0) { list.innerHTML = '<li style="text-align:center; color:#999; padding:10px;">هیچ وەسڵێک نییە</li>'; return; }
    history.slice(0, 50).forEach((rec, idx) => { 
        const li = document.createElement('li'); li.className = 'history-card'; li.innerHTML = `<div class="history-info" onclick="openReceiptModal(${idx})"><span class="history-date">#${idx+1} &nbsp; ${rec.date}</span><span class="history-amount">${rec.totalStr}</span></div><button class="btn-delete-receipt" onclick="deleteReceipt(event, ${idx})">🗑️</button>`; list.appendChild(li);
    });
}

function deleteReceipt(e, idx) { if(confirm("دڵنیای لە سڕینەوەی ئەم وەسڵە؟")) { let history = JSON.parse(localStorage.getItem('khalkhalanFull')) || []; history.splice(idx, 1); localStorage.setItem('khalkhalanFull', JSON.stringify(history)); loadHistory(); } }

function openReceiptModal(index) {
    const rec = (JSON.parse(localStorage.getItem('khalkhalanFull')) || [])[index]; if(!rec) return;
    let rows = '';
    rec.items.forEach(it => { rows += `<tr><td style="border: 1px solid #000; padding: 4px 2px; word-break: break-word; white-space: normal; text-align: right;">${escHtml(it.name)}</td><td style="border: 1px solid #000; padding: 4px 2px; text-align: center;">${it.qty}</td><td style="border: 1px solid #000; padding: 4px 2px; text-align: center;">${it.price}</td><td style="border: 1px solid #000; padding: 4px 2px; text-align: center;">${it.total}</td></tr>`; });
    const noteHtml = rec.note ? `<div style="text-align:right; margin-bottom:10px; font-size:14px; border-top:1px dashed var(--border-color); padding-top:5px; color:var(--text-color);"><b>تێبینی:</b> ${escHtml(rec.note)}</div>` : '';
    const tafqeetHtml = rec.tafqeet ? `<div class="tafqeet-text">تەنها: ${rec.tafqeet}</div>` : '';
    document.getElementById('modalBody').innerHTML = `<div id="captureArea" class="receipt-print" dir="rtl"><h2 style="text-align:center; margin: 0 0 5px 0;">مارکێتی خاڵخاڵان</h2><p style="text-align:center; margin: 0 0 15px 0;">خاوەنی: محمد بێستوون <br>ناونیشان: چەمچەماڵ - ئەنفالەکان<br><span style="direction:ltr; display:inline-block; margin-top:5px;">${rec.date}</span></p><table style="width: 100%; border-collapse: collapse; margin-bottom: 15px; table-layout: fixed;"><thead><tr><th style="width: 50%; border: 1px solid #000; padding: 4px 2px; text-align: right;">بابەت</th><th style="width: 15%; border: 1px solid #000; padding: 4px 2px;">بڕ</th><th style="width: 17.5%; border: 1px solid #000; padding: 4px 2px;">نرخ</th><th style="width: 17.5%; border: 1px solid #000; padding: 4px 2px;">کۆ</th></tr></thead><tbody>${rows}</tbody></table>${noteHtml}<div class="receipt-total" style="color:var(--text-color);">کۆی گشتی: ${rec.totalStr}</div>${tafqeetHtml}</div>`;
    document.getElementById('modalBtns').innerHTML = `<button class="btn btn-print" onclick="window.print();">🖨️ پرێنتکردن</button><button class="btn btn-download" onclick="downloadReceiptImage()">📥 مۆبایل</button><button class="btn btn-close" onclick="closeModal()">داخستن</button>`;
    document.getElementById('receiptModal').style.display = 'flex';
}

// --- قەرزەکان ---
function switchDebtMode(mode) {
    currentDebtMode = mode;
    if(mode === 'customer') { 
        document.getElementById('debtTotalTitle').innerText = 'کۆی گشتی قەرزی بازاڕ:'; 
        document.getElementById('debtFormTitle').innerText = 'تۆمارکردنی مامەڵەی نوێ (کڕیار)'; 
        document.getElementById('debtorNameLabel').innerText = 'ناوی کڕیار:'; 
        document.getElementById('lblTypeAdd').innerHTML = 'قەرزی برد 🔴'; 
        document.getElementById('lblTypePay').innerHTML = 'پارەی هێنایەوە 🟢'; 
        document.getElementById('debtListTitle').innerText = 'لیستی قەرزدارەکان (کڕیار)'; 
    } else { 
        document.getElementById('debtTotalTitle').innerText = 'کۆی قەرزی کۆمپانیاکان (لەسەر من):'; 
        document.getElementById('debtFormTitle').innerText = 'تۆمارکردنی مامەڵەی نوێ (کۆمپانیا / مەندوب)'; 
        document.getElementById('debtorNameLabel').innerText = 'ناوی کۆمپانیا / مەندوب:'; 
        document.getElementById('lblTypeAdd').innerHTML = 'قەرزم کرد 🔴'; 
        document.getElementById('lblTypePay').innerHTML = 'قەرزم دایەوە 🟢'; 
        document.getElementById('debtListTitle').innerText = 'لیستی قەرزەکانی سەر خۆم'; 
    }
    document.getElementById('debtorName').value = ''; 
    document.getElementById('debtAmount').value = ''; 
    document.getElementById('debtNote').value = ''; 
    document.getElementById('debtDueDate').value = ''; 
    document.getElementById('typeAdd').checked = true; 
    toggleDueDateVisibility(); 
    renderDebtorsList();
}

function toggleDueDateVisibility() { document.getElementById('dueDateContainer').style.display = document.getElementById('typePay').checked ? 'none' : 'block'; }
function getDebts() { return JSON.parse(localStorage.getItem(currentDebtMode === 'customer' ? 'khalkhalanDebts' : 'khalkhalanCompanyDebts')) || {}; }
function saveDebts(data) { localStorage.setItem(currentDebtMode === 'customer' ? 'khalkhalanDebts' : 'khalkhalanCompanyDebts', JSON.stringify(data)); renderDebtorsList(); }

function showAutocomplete() {
    const val = document.getElementById('debtorName').value.trim().toLowerCase(); const list = document.getElementById('autocompleteList'); list.innerHTML = '';
    if (!val) { list.style.display = 'none'; return; }
    const debts = getDebts(); const names = Object.keys(debts).filter(n => n.toLowerCase().includes(val));
    if (names.length === 0) { list.style.display = 'none'; return; }
    list.style.display = 'block'; names.forEach(name => { const item = document.createElement('div'); item.className = 'autocomplete-item'; item.innerText = name; item.onmousedown = function() { document.getElementById('debtorName').value = name; list.style.display = 'none'; }; list.appendChild(item); });
}

function hideAutocompleteDelayed() { setTimeout(() => { document.getElementById('autocompleteList').style.display = 'none'; }, 200); }

function saveDebtTransaction() {
    const nameInput = document.getElementById('debtorName').value.trim(); const amountInput = unformat(document.getElementById('debtAmount').value); const type = document.querySelector('input[name="debtType"]:checked').value; const currency = document.querySelector('input[name="debtCurrency"]:checked').value; const note = document.getElementById('debtNote').value.trim(); const dueDate = document.getElementById('debtDueDate').value;
    if(!nameInput || amountInput <= 0) return alert("تکایە ناو و بڕ بە دروستی بنووسە!");
    let debts = getDebts(); if(!debts[nameInput]) debts[nameInput] = { totalIQD: 0, totalUSD: 0, history: [] };
    if(debts[nameInput].total !== undefined) { debts[nameInput].totalIQD = debts[nameInput].total; delete debts[nameInput].total; }
    let currentTotal = currency === 'IQD' ? debts[nameInput].totalIQD : debts[nameInput].totalUSD;
    if(type === 'add') currentTotal += amountInput; else { currentTotal -= amountInput; if(currentTotal < 0) currentTotal = 0; }
    if(currency === 'IQD') debts[nameInput].totalIQD = currentTotal; else debts[nameInput].totalUSD = currentTotal;
    if(type === 'add' && dueDate) debts[nameInput].dueDate = dueDate;
    debts[nameInput].history.unshift({ date: new Date().toLocaleDateString('en-GB') + " " + new Date().toLocaleTimeString('en-US', {hour:'2-digit', minute:'2-digit'}), type: type, amount: amountInput, currency: currency, note: note, balance: currentTotal });
    saveDebts(debts); document.getElementById('debtorName').value = ''; document.getElementById('debtAmount').value = ''; document.getElementById('debtNote').value = ''; document.getElementById('debtDueDate').value = '';
    if(type === 'pay' && currentTotal > 0) { setTimeout(() => { pendingExtendDateName = nameInput; document.getElementById('extendDateText').innerText = `هێشتا بڕی ${currentTotal.toLocaleString()} ${currency === 'IQD' ? 'دینار' : 'دۆلار'} ماوە. ئایا دەتەوێت کاتەکەی بۆ درێژ بکەیتەوە؟`; document.getElementById('newExtendedDate').value = debts[nameInput].dueDate || ''; document.getElementById('extendDateModal').style.display = 'flex'; }, 100); } else { alert("مامەڵەکە بە سەرکەوتوویی تۆمارکرا."); }
}

function confirmExtendDate() {
    const newDate = document.getElementById('newExtendedDate').value;
    if(newDate && pendingExtendDateName) { let debts = getDebts(); if(debts[pendingExtendDateName]) { debts[pendingExtendDateName].dueDate = newDate; saveDebts(debts); if(document.getElementById('receiptModal').style.display === 'flex') openDebtModal(pendingExtendDateName); alert("کاتی قەرزەکە بە سەرکەوتوویی درێژکرایەوە!"); } } closeExtendDateModal();
}
function closeExtendDateModal() { document.getElementById('extendDateModal').style.display = 'none'; pendingExtendDateName = ''; }

function renderDebtorsList() {
    const debts = getDebts(); const listDiv = document.getElementById('debtorsList'); const searchTerm = document.getElementById('searchDebtor').value.trim().toLowerCase(); listDiv.innerHTML = ''; let globalIQD = 0; let globalUSD = 0; let hasResults = false; const today = new Date().toISOString().split('T')[0];
    
    const sortedNames = Object.keys(debts).sort((a, b) => { 
        let dataA = debts[a]; let dataB = debts[b]; 
        let tA = (dataA.totalIQD || 0) + ((dataA.totalUSD || 0) * 1500); 
        let tB = (dataB.totalIQD || 0) + ((dataB.totalUSD || 0) * 1500); 
        
        let getWeight = (data, t) => {
            if (t === 0) return 0;
            if (!data.dueDate) return 1;
            if (data.dueDate <= today) return 3;
            const diffTime = Math.abs(new Date(data.dueDate) - new Date(today));
            const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)); 
            if (diffDays <= 3) return 2.5;
            return 2;
        };

        let wA = getWeight(dataA, tA);
        let wB = getWeight(dataB, tB);

        if (wA !== wB) return wB - wA; 

        if (wA >= 2 && dataA.dueDate && dataB.dueDate) {
            if (dataA.dueDate < dataB.dueDate) return -1;
            if (dataA.dueDate > dataB.dueDate) return 1;
        }

        return tB - tA; 
    });

    sortedNames.forEach(name => {
        const data = debts[name]; let dIQD = data.totalIQD !== undefined ? data.totalIQD : (data.total || 0); let dUSD = data.totalUSD || 0; globalIQD += dIQD; globalUSD += dUSD;
        if(name.toLowerCase().includes(searchTerm)) {
            hasResults = true; const card = document.createElement('div'); card.className = 'debtor-card'; 
            
            let amountsHtml = ''; if(dIQD > 0) amountsHtml += `<span class="debtor-amount">${dIQD.toLocaleString()} دینار</span>`; if(dUSD > 0) amountsHtml += `<span class="debtor-amount usd" style="margin-top:4px;">${dUSD.toLocaleString()} دۆلار</span>`; if(dIQD === 0 && dUSD === 0) amountsHtml = `<span class="debtor-amount zero">سفر بووەتەوە</span>`;
            
            let dueHtml = '';
            if (data.dueDate && (dIQD > 0 || dUSD > 0)) {
                let isOverdue = data.dueDate <= today;
                let diffDays = Math.ceil((new Date(data.dueDate) - new Date(today)) / (1000 * 60 * 60 * 24));
                let isNear = diffDays > 0 && diffDays <= 3;
                
                let color = isOverdue ? 'var(--danger)' : (isNear ? 'var(--warning)' : 'var(--primary)');
                let text = isOverdue ? '(کاتی تێپەڕیوە!)' : (isNear ? '(نزیک بووەتەوە)' : '(کاتی دیاریکراوە)');
                
                if(isOverdue) card.classList.add('debt-overdue');
                else if(isNear) card.classList.add('debt-near');
                
                dueHtml = `<div style="font-size:12px; margin-top:5px; color:${color}; font-weight:bold;">📅 کاتی دانەوە: <span dir="ltr">${data.dueDate}</span> ${text}</div>`;
            }

            const deleteBtnHtml = (dIQD === 0 && dUSD === 0) ? `<button onclick="deleteDebtor(event, ${jsArg(name)})" class="btn-delete-receipt" style="padding:6px;">🗑️</button>` : '';
            card.innerHTML = `<div style="flex-grow:1;" onclick="openDebtModal(${jsArg(name)})"><span class="debtor-name">👤 ${escHtml(name)}</span>${dueHtml}</div><div style="display:flex; align-items:center;" onclick="openDebtModal(${jsArg(name)})"><div style="margin-left:10px; text-align:left;">${amountsHtml}</div>${deleteBtnHtml}</div>`; listDiv.appendChild(card);
        }
    });
    
    document.getElementById('totalMarketDebtIQD').innerText = globalIQD.toLocaleString(); document.getElementById('totalMarketDebtUSD').innerText = globalUSD.toLocaleString(); 
    
    if(!hasResults) listDiv.innerHTML = '<p style="text-align:center; color:#999;">نەدۆزرایەوە.</p>';
}

function deleteDebtor(event, name) { event.stopPropagation(); if(confirm(currentDebtMode === 'customer' ? `دڵنیای لە سڕینەوەی مامەڵەکانی "${name}"؟` : `دڵنیای لە سڕینەوەی کۆمپانیای "${name}"؟`)) { let debts = getDebts(); delete debts[name]; saveDebts(debts); } }

function openDebtModal(name) {
    const debts = getDebts(); const data = debts[name]; if(!data) return;
    let dIQD = data.totalIQD !== undefined ? data.totalIQD : (data.total || 0); let dUSD = data.totalUSD || 0; let historyRows = '';
    const labelAdd = currentDebtMode === 'customer' ? 'قەرزی برد' : 'قەرزم کرد'; const labelPay = currentDebtMode === 'customer' ? 'پارەی هێنایەوە' : 'قەرزم دایەوە';
    data.history.forEach(h => { const typeLabel = h.type === 'add' ? `<span style="color:red;">${labelAdd}</span>` : `<span style="color:green;">${labelPay}</span>`; const curLabel = h.currency === 'USD' ? '$' : 'دینار'; const noteText = h.note ? `<br><small style="color:#777;">تێبینی: ${escHtml(h.note)}</small>` : ''; historyRows += `<tr><td style="font-size:11px; direction:ltr;">${h.date}</td><td>${typeLabel}</td><td><span dir="ltr">${h.amount.toLocaleString()} ${curLabel}</span></td><td><b>${h.balance.toLocaleString()}</b>${noteText}</td></tr>`; });
    const quickActionsHtml = `<div data-html2canvas-ignore="true"><div class="quick-actions"><button class="btn-quick btn-quick-add" onclick="toggleQuickForm('add')">🔴 قەرزی نوێ</button><button class="btn-quick btn-quick-pay" onclick="toggleQuickForm('pay')">🟢 ${labelPay}</button></div><div id="quickFormArea" class="quick-form-area"><select id="quickCurrency"><option value="IQD">دینار</option><option value="USD">دۆلار</option></select><input type="text" id="quickAmount" class="format-num" inputmode="decimal" placeholder="بڕی پارە..."><input type="text" id="quickNote" placeholder="تێبینی..."><div id="quickDueDateContainer" style="display:none;"><input type="date" id="quickDueDate" style="width:100%; margin-bottom:10px; padding:10px; border-radius:6px; border:1px solid var(--border-color); background:var(--container-bg); color:var(--text-color);"></div><div style="display:flex; gap:10px;"><button class="btn btn-save" id="quickSubmitBtn" onclick="submitQuickDebt(${jsArg(name)})">تۆمارکردن</button><button class="btn btn-clear" onclick="toggleQuickForm('close')">داخستن</button></div></div></div>`;
    let iqdHtml = dIQD > 0 ? `<div style="font-size:22px; color:var(--danger);">${dIQD.toLocaleString()} دینار</div>` : ''; let usdHtml = dUSD > 0 ? `<div style="font-size:22px; color:var(--accent); margin-top:10px;">${dUSD.toLocaleString()} دۆلار</div>` : ''; let zeroHtml = (dIQD === 0 && dUSD === 0) ? `<div style="font-size:22px; color:var(--success);">سفر بووەتەوە</div>` : '';
    const tafqeetIqd = dIQD > 0 ? `<div class="tafqeet-text">تەنها: ${numberToKurdishWords(dIQD)} دینار</div>` : ''; const tafqeetUsd = dUSD > 0 ? `<div class="tafqeet-text">تەنها: ${numberToKurdishWords(dUSD)} دۆلار</div>` : '';
    document.getElementById('modalBody').innerHTML = `${quickActionsHtml}<div id="captureArea" class="receipt-print" dir="rtl" style="color:var(--text-color); background:var(--container-bg);"><h2 style="text-align:center; margin: 0 0 5px 0; color:var(--text-color);">مارکێتی خاڵخاڵان </h2><p style="text-align:center; margin: 0 0 15px 0; color:var(--text-color);">خاوەنی: محمد بێستوون   <br>${currentDebtMode === 'customer' ? 'کڕیار' : 'کۆمپانیا'}: <b>${escHtml(name)}</b></p><div class="receipt-total" style="text-align:center; border:none; padding:10px; background:var(--input-bg); border-radius:8px; margin-bottom:15px; color:var(--text-color);">کۆی قەرزی ماوە:<br> ${iqdHtml} ${usdHtml} ${zeroHtml}</div>${tafqeetIqd}${tafqeetUsd}<table style="margin-top:15px; width:100%; text-align:center;"><tr><th>بەروار</th><th>جۆر</th><th>بڕ</th><th>ماوە</th></tr>${historyRows}</table></div>`;
    document.getElementById('modalBtns').innerHTML = `<button class="btn btn-print" onclick="window.print();">🖨️ پرێنتکردن</button><button class="btn btn-download" onclick="downloadReceiptImage()">📥 مۆبایل</button><button class="btn btn-close" onclick="closeModal()">داخستن</button>`;
    document.getElementById('receiptModal').style.display = 'flex';
}

function toggleQuickForm(type) { const area = document.getElementById('quickFormArea'); if(type === 'close') { area.style.display = 'none'; return; } area.style.display = 'block'; currentQuickAction = type; document.getElementById('quickSubmitBtn').innerText = type === 'add' ? 'تۆمارکردن 🔴' : 'تۆمارکردن 🟢'; document.getElementById('quickDueDateContainer').style.display = type === 'add' ? 'block' : 'none'; }

function submitQuickDebt(name) {
    const amt = unformat(document.getElementById('quickAmount').value); const cur = document.getElementById('quickCurrency').value; const note = document.getElementById('quickNote').value.trim(); const dueDate = document.getElementById('quickDueDate').value;
    if(!amt || amt <= 0) return alert("بڕەکە هەڵەیە!");
    let debts = getDebts(); let currentTotal = cur === 'IQD' ? (debts[name].totalIQD !== undefined ? debts[name].totalIQD : debts[name].total || 0) : (debts[name].totalUSD || 0);
    if(currentQuickAction === 'add') currentTotal += amt; else { currentTotal -= amt; if(currentTotal < 0) currentTotal = 0; }
    if(cur === 'IQD') debts[name].totalIQD = currentTotal; else debts[name].totalUSD = currentTotal; if(currentQuickAction === 'add' && dueDate) debts[name].dueDate = dueDate;
    debts[name].history.unshift({ date: new Date().toLocaleDateString('en-GB') + " " + new Date().toLocaleTimeString('en-US', {hour:'2-digit', minute:'2-digit'}), type: currentQuickAction, amount: amt, currency: cur, note: note, balance: currentTotal });
    saveDebts(debts); openDebtModal(name); 
    if(currentQuickAction === 'pay' && currentTotal > 0) { setTimeout(() => { pendingExtendDateName = name; document.getElementById('extendDateText').innerText = `هێشتا بڕی ${currentTotal.toLocaleString()} ${cur === 'IQD' ? 'دینار' : 'دۆلار'} ماوە. ئایا دەتەوێت کاتەکەی بۆ درێژ بکەیتەوە؟`; document.getElementById('newExtendedDate').value = debts[name].dueDate || ''; document.getElementById('extendDateModal').style.display = 'flex'; }, 100); }
}
// --- پاشەکەوتکردن و هێنانەوەی داتا (Backup & Restore) ---
function importData(event) {
    const file = event.target.files[0]; if(!file) return;
    if(confirm("ئاگاداربە! داتای ئێستات دەسڕێتەوە و هی ناو فایلەکە دادەنێت. دڵنیای؟")) {
        const reader = new FileReader();
        reader.onload = function(e) {
            try {
                const parsedData = JSON.parse(e.target.result);
                if((parsedData.receiptsCompare || parsedData.receipts) && parsedData.debts) {
                    localStorage.setItem('khalkhalanFull', parsedData.receiptsCompare || parsedData.receipts || "[]"); 
                    localStorage.setItem('khalkhalanSalesData', parsedData.salesData || "[]"); 
                    localStorage.setItem('khalkhalanDebts', parsedData.debts); 
                    if(parsedData.companyDebts) localStorage.setItem('khalkhalanCompanyDebts', parsedData.companyDebts); 
                    if(parsedData.inventory) localStorage.setItem('khalkhalanInventory', parsedData.inventory); 
                    if(parsedData.expenses) localStorage.setItem('khalkhalanExpenses', parsedData.expenses); 
                    if(parsedData.adminPin) localStorage.setItem('khalkhalanAdminPin', parsedData.adminPin); 
                    alert("داتاکان بە سەرکەوتوویی گەڕێندرانەوە!"); location.reload();
                } else { alert("فایلەکە هەڵەیە!"); }
            } catch (error) { alert("نەتوانرا فایلەکە بخوێندرێتەوە."); }
        }; reader.readAsText(file);
    } event.target.value = '';
}

/* ================================================================
   زیادکراوەکان (Modern UI + چاککردنی دۆخی گەڕاوە)
   ================================================================ */
/* ==========================================================
   modern.js  —  دەبێت دوای script.js بێت
   هیچ دێڕێکی script.js دەستکاری نەکراوە.
   ========================================================== */

/* ---------- ١. چاککردنی دۆخی گەڕاوە ----------
   فەنکشنی toggleReturnMode لە script.js دا نەبوو، بۆیە دوگمەکە کاری نەدەکرد. */
function toggleReturnMode() {
    isReturnMode = !isReturnMode;
    document.body.classList.toggle('return-mode', isReturnMode);

    const toggleBtn = document.getElementById('returnToggleBtn');
    if (toggleBtn) {
        toggleBtn.innerHTML = isReturnMode
            ? '🔄 دۆخی گەڕاندنەوە (چالاک)'
            : '🔄 دۆخی گەڕاندنەوە (ناچالاک)';
    }
    const saleBtn = document.getElementById('mainSaleBtn');
    if (saleBtn) {
        saleBtn.innerHTML = isReturnMode
            ? '🔄 گەڕاندنەوە و تۆمارکردن (پرێنت)'
            : '🛒 فرۆشتن و تۆمارکردن (پرێنت)';
    }
}

/* ---------- ٣. ئایکۆنی SVG لە جیاتی ئیمۆجی (کارتەکانی داشبۆرد) ---------- */
(function applySvgIcons() {
    const icons = {
        'card-sales':    '<circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/>',
        'card-compare':  '<path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8"/><path d="M12 17.5v-11"/>',
        'card-add-inv':  '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
        'card-inv':      '<path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
        'card-offers':   '<path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r=".5" fill="currentColor"/>',
        'card-stats':    '<path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
        'card-expenses': '<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
        'card-debts':    '<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>',
        'card-backup':   '<circle cx="12" cy="12" r="3"/><path d="M12 1v3M12 20v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M1 12h3M20 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>',
        'card-stock':    '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 16v-3"/><path d="M12 16V8"/><path d="M17 16v-6"/>',
        'card-expiry':   '<path d="M5 22h14"/><path d="M5 2h14"/><path d="M17 22v-4.17a2 2 0 0 0-.59-1.42L12 12l-4.41 4.41A2 2 0 0 0 7 17.83V22"/><path d="M7 2v4.17a2 2 0 0 0 .59 1.42L12 12l4.41-4.41A2 2 0 0 0 17 6.17V2"/>',
        'card-item-report': '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/><path d="M8 11h6"/><path d="M11 8v6"/>',
        'card-insights': '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
        'card-debts-company': '<path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z"/><path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/><path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2"/><path d="M10 6h4"/><path d="M10 10h4"/><path d="M10 14h4"/><path d="M10 18h4"/>'
    };
    document.querySelectorAll('.menu-card').forEach(card => {
        const iconBox = card.querySelector('.icon');
        if (!iconBox) return;
        for (const cls in icons) {
            if (card.classList.contains(cls)) {
                iconBox.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + icons[cls] + '</svg>';
                break;
            }
        }
    });
})();

/* ---------- ٤. Toast لە جیاتی alert ---------- */
(function setupToast() {
    const nativeAlert = window.alert.bind(window);

    window.showToast = function (msg, type) {
        let host = document.getElementById('toastHost');
        if (!host) {
            host = document.createElement('div');
            host.id = 'toastHost';
            document.body.appendChild(host);
        }
        const t = document.createElement('div');
        t.className = 'toast-item' + (type === 'error' ? ' error' : '');
        t.textContent = (type === 'error' ? '⚠️ ' : '✅ ') + msg;
        host.appendChild(t);
        setTimeout(() => t.classList.add('hide'), 2600);
        setTimeout(() => t.remove(), 3000);
    };

    window.alert = function (msg) {
        msg = String(msg == null ? '' : msg);
        // لە دوای هێنانەوەی داتا پەیج ڕیلۆد دەبێت، بۆیە alert ی ئاسایی دەمێنێتەوە
        if (msg.indexOf('گەڕێندرانەوە') !== -1) { nativeAlert(msg); return; }
        const bad = /هەڵە|تکایە|نەتوانرا|ئاگاداربە|هیچ|کورتە|بەتاڵە|نییە/.test(msg);
        window.showToast(msg, bad ? 'error' : 'success');
    };
})();


/* ================================================================
   سیستەمی کاشێر: یوزەر و پاسۆرد، شیفت، مووچەی ڕۆژانە، ڕاپۆرتی کاشێر
   (هەموو ئەمە زیادکراوە، هیچ دێڕێکی ئەسڵی نەگۆڕاوە)
   ================================================================ */
(function () {
    'use strict';

    const K_USERS = 'khalkhalanUsers';
    const K_SHIFTS = 'khalkhalanShifts';
    const K_SESSION = 'khalkhalanSession';
    const OWNER_USER = 'admin';
    const ADMIN_TABS = ['tab-inventory', 'tab-offers', 'tab-stats', 'tab-expenses', 'tab-debts', 'tab-backup', 'tab-cashiers', 'tab-stock', 'tab-expiry', 'tab-item-report', 'tab-insights', 'tab-purchase', 'tab-stocktake', 'tab-prices', 'tab-customers', 'tab-activity'];

    const $ = id => document.getElementById(id);
    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } };
    const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));
    const toast = (m, t) => (window.showToast ? window.showToast(m, t) : alert(m));
    const fmtTime = ts => new Date(ts).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    const fmtDate = ts => new Date(ts).toLocaleDateString('en-GB');
    const fmtDur = ms => { const m = Math.max(0, Math.round(ms / 60000)); return Math.floor(m / 60) + ' کاتژمێر و ' + (m % 60) + ' خولەک'; };
    const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const ownerPass = () => String(localStorage.getItem('khalkhalanAdminPin') || '0000').replace(/^"(.*)"$/, '$1');

    /* ---------- SHA-256 (بۆ پاراستنی پاسۆردی کاشێرەکان، بەبێ پێویستی بە HTTPS) ---------- */
    function sha256(ascii) {
        function rr(v, a) { return (v >>> a) | (v << (32 - a)); }
        var maxWord = Math.pow(2, 32), result = '', i, j, words = [], bitLen = ascii.length * 8;
        var hash = sha256.h = sha256.h || [], k = sha256.k = sha256.k || [], pc = k.length, comp = {};
        for (var c = 2; pc < 64; c++) {
            if (!comp[c]) {
                for (i = 0; i < 313; i += c) comp[i] = c;
                hash[pc] = (Math.pow(c, .5) * maxWord) | 0;
                k[pc++] = (Math.pow(c, 1 / 3) * maxWord) | 0;
            }
        }
        ascii += '\x80';
        while (ascii.length % 64 - 56) ascii += '\x00';
        for (i = 0; i < ascii.length; i++) {
            j = ascii.charCodeAt(i);
            if (j >> 8) return '';
            words[i >> 2] |= j << ((3 - i) % 4) * 8;
        }
        words[words.length] = ((bitLen / maxWord) | 0);
        words[words.length] = (bitLen);
        for (j = 0; j < words.length;) {
            var w = words.slice(j, j += 16), old = hash;
            hash = hash.slice(0, 8);
            for (i = 0; i < 64; i++) {
                var w15 = w[i - 15], w2 = w[i - 2], a = hash[0], e = hash[4];
                var t1 = hash[7] + (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25)) + ((e & hash[5]) ^ ((~e) & hash[6])) + k[i] +
                    (w[i] = (i < 16) ? w[i] : (w[i - 16] + (rr(w15, 7) ^ rr(w15, 18) ^ (w15 >>> 3)) + w[i - 7] + (rr(w2, 17) ^ rr(w2, 19) ^ (w2 >>> 10))) | 0);
                var t2 = (rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
                hash = [(t1 + t2) | 0].concat(hash);
                hash[4] = (hash[4] + t1) | 0;
            }
            for (i = 0; i < 8; i++) hash[i] = (hash[i] + old[i]) | 0;
        }
        for (i = 0; i < 8; i++) for (j = 3; j + 1; j--) { var b = (hash[i] >> (j * 8)) & 255; result += ((b < 16) ? 0 : '') + b.toString(16); }
        return result;
    }
    const hashPw = (salt, pw) => sha256(unescape(encodeURIComponent(salt + ':' + pw)));
    const newSalt = () => newId() + newId();

    /* ---------- داتا ---------- */
    const getUsers = () => load(K_USERS, []);
    const saveUsers = v => save(K_USERS, v);
    const getShifts = () => load(K_SHIFTS, []);
    const saveShifts = v => save(K_SHIFTS, v);
    const getSession = () => load(K_SESSION, null);
    const setSession = s => { if (s) save(K_SESSION, s); else localStorage.removeItem(K_SESSION); };
    const isOwner = () => { const s = getSession(); return !!s && s.role === 'owner'; };

    /* ---------- خەرجی: مووچە خۆکارانە دەچێتە بەشی خەرجییەکان ---------- */
    function syncWageExpense(shift) {
        const exp = getExpenses();
        const idx = exp.findIndex(e => e.shiftId === shift.id);
        const wage = shift.wage || 0;
        if (wage > 0) {
            const ts = shift.end || Date.now();
            if (idx >= 0) { exp[idx].amount = wage; exp[idx].name = 'مووچەی ' + shift.userName; }
            else exp.unshift({ timestamp: ts, date: fmtDate(ts) + ' ' + fmtTime(ts), amount: wage, name: 'مووچەی ' + shift.userName, shiftId: shift.id, type: 'wage' });
        } else if (idx >= 0) {
            exp.splice(idx, 1);
        }
        localStorage.setItem('khalkhalanExpenses', JSON.stringify(exp));
        try { renderExpensesTable(); } catch (e) { }
        try { calculateGeneralStats(); } catch (e) { }
    }

    function closeShift(shiftId, wage, byOwner) {
        const shifts = getShifts();
        const s = shifts.find(x => x.id === shiftId);
        if (!s) return;
        s.end = Date.now();
        s.wage = wage > 0 ? wage : 0;
        if (byOwner) s.closedByOwner = true;
        saveShifts(shifts);
        syncWageExpense(s);
        endDayIfNoOpenShifts();
    }

    /* ---------- دیمەنی چوونەژوورەوە ---------- */
    function buildUI() {
        const gate = document.createElement('div');
        gate.id = 'loginGate';
        const ic = (p) => '<svg viewBox="0 0 24 24" aria-hidden="true">' + p + '</svg>';
        gate.innerHTML =
            '<div class="gate-shell">' +
              '<aside class="gate-brand">' +
                '<div class="gate-orb o1"></div><div class="gate-orb o2"></div><div class="gate-grid"></div>' +
                '<div class="gate-brand-mid">' +
                  '<img src="logo.svg" alt="" class="gate-hero-logo">' +
                  '<h1>مارکێتی <br><em>خاڵخاڵان</em></h1>' +
                  '<div class="gate-owner">خاوەنی: محمد بێستوون</div>' +
                  '<p>فرۆشتن، کۆگا، قەرز و ئامار — هەمووی لە یەک شوێندا، خێرا و ئاسان.</p>' +
                  '<ul class="gate-feats">' +
                    '<li>' + ic('<circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/>') + '<span>فرۆشتنی خێرا بە سکانەر</span></li>' +
                    '<li>' + ic('<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>') + '<span>کۆگا و ئاگادارکردنەوەی کەمی</span></li>' +
                    '<li>' + ic('<path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>') + '<span>ئامار و قازانجی ڕۆژانە</span></li>' +
                  '</ul>' +
                '</div>' +
                '<div class="gate-brand-foot"><span id="gateClock">--:--</span><span id="gateDate"></span></div>' +
              '</aside>' +
              '<main class="gate-panel">' +
                '<div class="gate-box">' +
                  '<h2>چوونەژوورەوە</h2>' +
                  '<p>بۆ دەستپێکردنی شیفت یوزەر و پاسۆردی خۆت بنووسە</p>' +
                  '<label class="gate-field"><span class="gate-ico">' + ic('<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>') + '</span>' +
                    '<input type="text" id="gateUser" placeholder="یوزەر" autocomplete="off" autocapitalize="off"></label>' +
                  '<label class="gate-field"><span class="gate-ico">' + ic('<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>') + '</span>' +
                    '<input type="password" id="gatePass" placeholder="پاسۆرد" autocomplete="off">' +
                    '<button type="button" class="gate-eye" id="gateEye" tabindex="-1" aria-label="پیشاندانی پاسۆرد">' + ic('<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>') + '</button></label>' +
                  '<button class="btn btn-save gate-submit" id="gateBtn">چوونەژوورەوە <span aria-hidden="true">←</span></button>' +
                  '<div class="gate-foot">دیزاین و دروستکردنی: شیروان شێرزاد</div>' +
                '</div>' +
              '</main>' +
            '</div>';
        document.body.appendChild(gate);
        $('gateBtn').onclick = doLogin;
        ['gateUser', 'gatePass'].forEach(id => $(id).addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); }));
        $('gateEye').onclick = () => {
            const p = $('gatePass');
            p.type = p.type === 'password' ? 'text' : 'password';
            $('gateEye').classList.toggle('on', p.type === 'text');
        };
        const tickGate = () => {
            const n = new Date();
            const c = $('gateClock'), d = $('gateDate');
            if (c) c.textContent = n.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
            if (d) d.textContent = n.toLocaleDateString('en-GB');
        };
        tickGate(); setInterval(tickGate, 15000);

        const sm = document.createElement('div');
        sm.className = 'modal';
        sm.id = 'shiftModal';
        sm.style.zIndex = '100500';
        sm.innerHTML = '<div class="modal-content" style="max-width:360px; text-align:center;"><div id="shiftModalBody"></div></div>';
        document.body.appendChild(sm);

        const bar = document.querySelector('.live-clock-bar');
        if (bar) {
            const chip = document.createElement('span');
            chip.id = 'currentUserChip';
            chip.style.display = 'none';
            bar.appendChild(chip);
        }

        const hideBtn = document.querySelector('[onclick="closeMarketReport()"]');
        if (hideBtn) hideBtn.classList.add('owner-only-ui');

        const grid = $('mainDashboard');
        if (grid) {
            const card = document.createElement('div');
            card.className = 'menu-card card-cashiers admin-only-card';
            card.setAttribute('onclick', "switchTab('tab-cashiers')");
            card.innerHTML = '<div class="admin-badge">🔐 بەڕێوەبەر</div>' +
                '<div class="icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg></div>' +
                '<h3>کاشێرەکان</h3><div class="desc">یوزەر، شیفت و مووچە</div>';
            const backup = grid.querySelector('.card-backup');
            if (backup) grid.insertBefore(card, backup); else grid.appendChild(card);
        }

        const tab = document.createElement('div');
        tab.id = 'tab-cashiers';
        tab.className = 'tab-content admin-only';
        tab.innerHTML =
            '<button class="back-home-btn" onclick="goHome()">🏠 گەڕانەوە بۆ سەرەتا</button>' +
            '<div class="debt-form" style="border-top:3px solid var(--accent);">' +
            '<h3 style="margin-top:0; text-align:center; color:var(--primary);">👤 زیادکردنی کاشێری نوێ</h3>' +
            '<div class="debt-input-group"><label>یوزەر (ناو):</label><input type="text" id="cshNewUser" placeholder="نموونە: ئەحمەد" autocomplete="off"></div>' +
            '<div class="debt-input-group"><label>پاسۆرد:</label><input type="text" id="cshNewPass" placeholder="لانی کەم ٣ پیت یان ژمارە" autocomplete="off"></div>' +
            '<button class="btn btn-save" onclick="CSH.addUser()">➕ زیادکردنی کاشێر</button>' +
            '</div>' +
            '<div class="history-section"><h3 style="color:var(--primary);">👥 لیستی کاشێرەکان</h3><div id="cshUsersList"></div></div>' +
            '<div class="history-section" style="border-top:3px solid var(--success);">' +
            '<h3 style="color:var(--success);">📋 ڕاپۆرتی کاشێر و مووچە</h3>' +
            '<div class="date-filter-box">' +
            '<div><label>مانگ:</label><input type="month" id="cshMonth" onchange="CSH.renderReport()"></div>' +
            '<div><label>کاشێر:</label><select id="cshFilter" onchange="CSH.renderReport()" class="csh-select"></select></div>' +
            '</div>' +
            '<div id="cshReport"></div>' +
            '</div>';
        const designer = document.querySelector('.designer-name');
        if (designer && designer.parentNode) designer.parentNode.insertBefore(tab, designer);
        else document.body.appendChild(tab);
    }

    function applySession() {
        const s = getSession();
        const gate = $('loginGate');
        const body = document.body;
        const btn = $('lockToggleBtn');
        const chip = $('currentUserChip');
        body.classList.remove('role-owner', 'role-cashier', 'no-session');
        if (!s) {
            systemUnlocked = false;
            body.classList.add('locked', 'no-session');
            gate.style.display = 'flex';
            if (chip) chip.style.display = 'none';
            return;
        }
        gate.style.display = 'none';
        const owner = s.role === 'owner';
        systemUnlocked = owner;
        body.classList.toggle('locked', !owner);
        body.classList.add(owner ? 'role-owner' : 'role-cashier');
        if (btn) {
            btn.innerHTML = owner ? '🔓 چوونەدەرەوە' : '🔒 داخستنی شیفت';
            btn.style.backgroundImage = owner ? 'var(--grad-success)' : 'var(--grad-danger)';
        }
        if (chip) {
            chip.style.display = 'inline-block';
            chip.textContent = (owner ? '👑 ' : '👤 ') + s.name;
        }
    }

    function resetWorkspace() {
        try { if (typeof isReturnMode !== 'undefined' && isReturnMode) toggleReturnMode(); } catch (e) { }
        try { clearSalesAfterPrint(); } catch (e) { }
        document.querySelectorAll('.modal').forEach(m => { if (m.id !== 'shiftModal') m.style.display = 'none'; });
        $('shiftModal').style.display = 'none';
        try { window.goHome(); } catch (e) { }
    }

    function hasUnsavedSale() {
        const gt = unformat(($('grandTotalSales') || {}).innerText);
        return gt > 0 && !isSaleProcessed;
    }

    function doLogin() {
        const u = $('gateUser').value.trim();
        const p = $('gatePass').value;
        if (!u || !p) return toast('یوزەر و پاسۆرد بنووسە!', 'error');
        const fail = () => { $('gatePass').value = ''; toast('یوزەر یان پاسۆردەکە هەڵەیە!', 'error'); };

        if (u.toLowerCase() === OWNER_USER) {
            if (p !== ownerPass()) return fail();
            setSession({ id: 'owner', name: 'خاوەنکار', role: 'owner' });
        } else {
            const user = getUsers().find(x => x.username.toLowerCase() === u.toLowerCase());
            if (!user || hashPw(user.salt, p) !== user.hash) return fail();
            const shifts = getShifts();
            let sh = shifts.find(x => x.userId === user.id && !x.end);
            if (!sh) {
                sh = { id: newId(), userId: user.id, userName: user.username, start: Date.now(), end: null, wage: null };
                shifts.push(sh);
                saveShifts(shifts);
            }
            ensureDayOpen();
            setSession({ id: user.id, name: user.username, role: 'cashier', shiftId: sh.id });
        }
        $('gateUser').value = '';
        $('gatePass').value = '';
        applySession();
        try { window.goHome(); } catch (e) { }
        if (isOwner() && ownerPass() === '0000') toast('⚠️ پاسۆردی خاوەنکار هێشتا 0000ـە، لە بەشی ڕێکخستن بیگۆڕە!', 'error');
    }

    function logoutNow() {
        setSession(null);
        resetWorkspace();
        applySession();
        $('gateUser').focus();
    }

    /* ---------- مۆداڵی مووچە ---------- */
    function showModal(html) { $('shiftModalBody').innerHTML = html; $('shiftModal').style.display = 'flex'; }
    function hideModal() { $('shiftModal').style.display = 'none'; }

    function bindAmountInput(preset) {
        const inp = $('smAmount'), words = $('smWords');
        if (!inp) return;
        if (preset > 0) inp.value = preset.toLocaleString('en-US');
        const upd = () => {
            const n = unformat(inp.value);
            words.textContent = n > 0 ? numberToKurdishWords(n) + ' دینار' : '';
        };
        inp.addEventListener('input', () => setTimeout(upd, 0));
        upd();
        setTimeout(() => inp.focus(), 80);
    }

    // کاشێر: داخستنی شیفت
    function cashierClose() {
        const s = getSession();
        if (!s || s.role !== 'cashier') return;
        if (hasUnsavedSale() && !confirm('⚠️ وەسڵی فرۆشتنەکەت سەیڤ نەکردووە!\nدڵنیای دەتەوێت شیفت دابخەیت؟')) return;
        stepAsk();

        function stepAsk() {
            showModal(
                '<h3 style="margin-top:0; color:var(--primary);">داخستنی شیفت</h3>' +
                '<p style="font-weight:bold;">مووچەی ڕۆژانەت وەردەگریت؟</p>' +
                '<div style="display:flex; gap:10px;"><button class="btn btn-save" id="smYes">بەڵێ</button><button class="btn btn-clear" id="smNo">نەخێر</button></div>' +
                '<button class="btn" id="smCancel" style="margin-top:10px; width:100%; background:var(--input-bg); color:var(--text-color); border:1px solid var(--border-color);">پاشگەزبوونەوە</button>');
            $('smYes').onclick = () => stepAmount(0);
            $('smNo').onclick = () => { closeShift(s.shiftId, 0, false); hideModal(); logoutNow(); toast('شیفت داخرا. مووچە وەرنەگیرا.'); };
            $('smCancel').onclick = hideModal;
        }
        function stepAmount(preset) {
            showModal(
                '<h3 style="margin-top:0; color:var(--primary);">مووچەی ڕۆژانە</h3>' +
                '<p style="font-size:13px;">ئەو بڕە پارەیەی ئەمڕۆ وەرتگرتووە بنووسە:</p>' +
                '<input type="text" id="smAmount" class="format-num" inputmode="decimal" placeholder="نموونە: 20,000" style="font-size:22px; font-weight:bold; margin-bottom:8px;">' +
                '<div id="smWords" class="sm-words"></div>' +
                '<div style="display:flex; gap:10px; margin-top:12px;"><button class="btn btn-save" id="smNext">بەردەوام بە</button><button class="btn btn-clear" id="smBack">گەڕانەوە</button></div>');
            bindAmountInput(preset);
            $('smBack').onclick = stepAsk;
            $('smNext').onclick = () => {
                const n = unformat($('smAmount').value);
                if (n <= 0) return toast('تکایە بڕی مووچەکە بنووسە!', 'error');
                stepConfirm(n);
            };
        }
        function stepConfirm(n) {
            showModal(
                '<h3 style="margin-top:0; color:var(--warning);">⚠️ دڵنیابوونەوە</h3>' +
                '<p>ئایا دڵنیای مووچەی ڕۆژانەت</p>' +
                '<div style="font-size:30px; font-weight:900; color:var(--danger);">' + n.toLocaleString('en-US') + ' دینار</div>' +
                '<div class="sm-words" style="margin:6px 0 12px;">' + esc(numberToKurdishWords(n)) + ' دینار</div>' +
                (n >= 500000 ? '<div style="color:var(--danger); font-weight:bold; font-size:13px; margin-bottom:10px;">⚠️ ئەم بڕە زۆر گەورەیە، تکایە بەوردی بپشکنە!</div>' : '') +
                '<p style="font-size:13px;">دوای تۆمارکردن ناتوانیت بیگۆڕیت.</p>' +
                '<div style="display:flex; gap:10px;"><button class="btn btn-save" id="smOk">بەڵێ، تۆمار بکە</button><button class="btn btn-clear" id="smFix">نەخێر، چاکی دەکەمەوە</button></div>');
            $('smFix').onclick = () => stepAmount(n);
            $('smOk').onclick = () => { closeShift(s.shiftId, n, false); hideModal(); logoutNow(); toast('شیفت داخرا و مووچەکەت تۆمارکرا.'); };
        }
    }

    // خاوەنکار: داخستنی دەستی / دەستکاریکردنی مووچە
    function ownerWageModal(title, intro, preset, onSave) {
        showModal(
            '<h3 style="margin-top:0; color:var(--primary);">' + esc(title) + '</h3>' +
            '<p style="font-size:13px;">' + esc(intro) + '</p>' +
            '<input type="text" id="smAmount" class="format-num" inputmode="decimal" placeholder="بڕی مووچە (٠ = بێ مووچە)" style="font-size:20px; font-weight:bold; margin-bottom:8px;">' +
            '<div id="smWords" class="sm-words"></div>' +
            '<div style="display:flex; gap:10px; margin-top:12px;"><button class="btn btn-save" id="smSave">تۆمارکردن</button><button class="btn btn-clear" id="smCancel">پاشگەزبوونەوە</button></div>');
        bindAmountInput(preset);
        $('smCancel').onclick = hideModal;
        $('smSave').onclick = () => { onSave(unformat($('smAmount').value)); hideModal(); };
    }

    /* ---------- تابی کاشێرەکان (تەنها خاوەنکار) ---------- */
    const CSH = {
        addUser() {
            const name = $('cshNewUser').value.trim();
            const pass = $('cshNewPass').value;
            if (!name) return toast('ناوی کاشێر بنووسە!', 'error');
            if (name.toLowerCase() === OWNER_USER) return toast('ئەم یوزەرە تایبەتە بە خاوەنکار، ناوێکی تر هەڵبژێرە!', 'error');
            if (pass.length < 3) return toast('پاسۆرد زۆر کورتە (لانی کەم ٣)!', 'error');
            const users = getUsers();
            if (users.some(u => u.username.toLowerCase() === name.toLowerCase())) return toast('ئەم یوزەرە پێشتر هەیە!', 'error');
            const salt = newSalt();
            users.push({ id: newId(), username: name, salt: salt, hash: hashPw(salt, pass), created: Date.now() });
            saveUsers(users);
            $('cshNewUser').value = '';
            $('cshNewPass').value = '';
            toast('کاشێر زیادکرا.');
            CSH.render();
        },
        deleteUser(id) {
            const u = getUsers().find(x => x.id === id);
            if (!u) return;
            if (getShifts().some(s => s.userId === id && !s.end)) return toast('ئەم کاشێرە شیفتێکی کراوەی هەیە، سەرەتا شیفتەکەی دابخە!', 'error');
            if (!confirm('دڵنیای لە سڕینەوەی یوزەر و پاسۆردی "' + u.username + '"؟\n(تۆماری شیفت و مووچەکانی دەمێنێتەوە)')) return;
            saveUsers(getUsers().filter(x => x.id !== id));
            toast('یوزەرەکە سڕایەوە.');
            CSH.render();
        },
        changePass(id) {
            const u = getUsers().find(x => x.id === id);
            if (!u) return;
            const p = prompt('پاسۆردی نوێ بۆ "' + u.username + '":');
            if (p === null) return;
            if (p.length < 3) return toast('پاسۆرد زۆر کورتە (لانی کەم ٣)!', 'error');
            const users = getUsers();
            const x = users.find(v => v.id === id);
            x.salt = newSalt();
            x.hash = hashPw(x.salt, p);
            saveUsers(users);
            toast('پاسۆردەکە گۆڕدرا.');
        },
        closeShiftManual(shiftId) {
            const s = getShifts().find(x => x.id === shiftId);
            if (!s) return;
            ownerWageModal('داخستنی شیفتی ' + s.userName,
                'ئەم شیفتە داخراو نەبوو. مووچەی ڕۆژانەی کاشێرەکە بنووسە (ئەگەر مووچەی نییە 0 بنووسە).', 0,
                n => { closeShift(shiftId, n, true); toast('شیفت داخرا.'); CSH.render(); });
        },
        editWage(shiftId) {
            const s = getShifts().find(x => x.id === shiftId);
            if (!s) return;
            ownerWageModal('دەستکاریکردنی مووچە', s.userName + ' — ' + fmtDate(s.start), s.wage || 0, n => {
                const shifts = getShifts();
                const x = shifts.find(v => v.id === shiftId);
                x.wage = n > 0 ? n : 0;
                x.edited = true;
                saveShifts(shifts);
                syncWageExpense(x);
                toast('مووچەکە نوێکرایەوە (لە خەرجییەکانیش گۆڕدرا).');
                CSH.render();
            });
        },
        deleteShift(shiftId) {
            const s = getShifts().find(x => x.id === shiftId);
            if (!s) return;
            if (!confirm('دڵنیای لە سڕینەوەی ئەم شیفتە؟\nمووچەکەشی لە بەشی خەرجییەکان دەسڕێتەوە.')) return;
            if (!s.end && getSession() && getSession().shiftId === shiftId) setSession(null);
            const dead = Object.assign({}, s, { wage: 0 });
            saveShifts(getShifts().filter(x => x.id !== shiftId));
            syncWageExpense(dead);
            endDayIfNoOpenShifts();
            if (!getSession()) applySession();
            CSH.render();
        },
        render() {
            renderUsers();
            CSH.renderReport();
        },
        renderReport: renderReport
    };
    window.CSH = CSH;

    function renderUsers() {
        const box = $('cshUsersList');
        if (!box) return;
        const users = getUsers();
        const shifts = getShifts();
        if (!users.length) { box.innerHTML = '<div style="text-align:center; color:#999; padding:12px;">هیچ کاشێرێک زیاد نەکراوە</div>'; return; }
        box.innerHTML = users.map(u => {
            const open = shifts.find(s => s.userId === u.id && !s.end);
            const status = open ? '<span class="csh-badge on">🟢 شیفتی کراوەیە لە ' + fmtTime(open.start) + '</span>' : '<span class="csh-badge">⚪ شیفتی داخراوە</span>';
            return '<div class="debtor-card" style="cursor:default; gap:8px; flex-wrap:wrap;">' +
                '<div><div class="debtor-name">👤 ' + esc(u.username) + '</div>' + status + '</div>' +
                '<div style="display:flex; gap:6px;">' +
                '<button class="btn-delete-row" style="background-image:var(--grad-warning);" onclick="CSH.changePass(\'' + u.id + '\')">🔑 پاسۆرد</button>' +
                '<button class="btn-delete-row" onclick="CSH.deleteUser(\'' + u.id + '\')">🗑️ سڕینەوە</button>' +
                '</div></div>';
        }).join('');
    }

    function renderReport() {
        const mEl = $('cshMonth'), fEl = $('cshFilter'), out = $('cshReport');
        if (!mEl || !fEl || !out) return;
        if (!mEl.value) { const n = new Date(); mEl.value = n.getFullYear() + '-' + String(n.getMonth() + 1).padStart(2, '0'); }
        const parts = mEl.value.split('-').map(Number);
        const start = new Date(parts[0], parts[1] - 1, 1).getTime();
        const end = new Date(parts[0], parts[1], 1).getTime();

        const users = getUsers();
        const allShifts = getShifts();
        const names = [];
        users.forEach(u => { if (!names.includes(u.username)) names.push(u.username); });
        allShifts.forEach(s => { if (!names.includes(s.userName)) names.push(s.userName); });

        const prev = fEl.value || '__all';
        fEl.innerHTML = '<option value="__all">هەموو کاشێرەکان</option>' + names.map(n => '<option value="' + esc(n) + '">' + esc(n) + '</option>').join('');
        fEl.value = names.includes(prev) || prev === '__all' ? prev : '__all';

        const shown = fEl.value === '__all' ? names : [fEl.value];
        const sales = load('khalkhalanSalesData', []).filter(r => r.cashier && r.timestamp >= start && r.timestamp < end);
        if (!shown.length) { out.innerHTML = '<div style="text-align:center; color:#999; padding:12px;">هێشتا هیچ کاشێرێک نییە</div>'; return; }

        out.innerHTML = shown.map(name => {
            const list = allShifts.filter(s => s.userName === name && s.start >= start && s.start < end).sort((a, b) => b.start - a.start);
            let wageSum = 0, closedCount = 0;
            const rows = list.map(s => {
                const closed = !!s.end;
                if (closed) { wageSum += s.wage || 0; closedCount++; }
                const dur = fmtDur((s.end || Date.now()) - s.start);
                const wageCell = closed
                    ? ((s.wage > 0 ? '<b style="color:var(--danger);">' + s.wage.toLocaleString('en-US') + '</b>' : '<span style="opacity:.6;">بێ مووچە</span>') + (s.edited ? ' <span title="خاوەنکار گۆڕیوێتی">✏️</span>' : ''))
                    : '—';
                const acts = closed
                    ? '<button class="btn-delete-row" style="background-image:var(--grad-warning);" onclick="CSH.editWage(\'' + s.id + '\')">✏️</button> <button class="btn-delete-row" onclick="CSH.deleteShift(\'' + s.id + '\')">🗑️</button>'
                    : '<button class="btn-delete-row" style="background-image:var(--grad-success);" onclick="CSH.closeShiftManual(\'' + s.id + '\')">داخستن</button> <button class="btn-delete-row" onclick="CSH.deleteShift(\'' + s.id + '\')">🗑️</button>';
                return '<tr><td style="direction:ltr;">' + fmtDate(s.start) + '</td><td style="direction:ltr;">' + fmtTime(s.start) + '</td>' +
                    '<td style="direction:ltr;">' + (closed ? fmtTime(s.end) : '<span class="csh-badge on">کراوەیە</span>') + '</td>' +
                    '<td style="font-size:12px;">' + dur + '</td><td>' + wageCell + '</td><td style="white-space:nowrap;">' + acts + '</td></tr>';
            }).join('');
            const mine = sales.filter(r => r.cashier === name);
            const salesTotal = mine.reduce((a, r) => a + (r.totalNum || 0), 0);
            return '<div class="csh-card"><h4>👤 ' + esc(name) + '</h4>' +
                '<div class="table-responsive"><table class="data-table"><thead><tr><th>ڕێکەوت</th><th>هاتن</th><th>چوونەدەر</th><th>ماوە</th><th>مووچە</th><th>⚙️</th></tr></thead><tbody>' +
                (rows || '<tr><td colspan="6" style="color:#999; padding:15px;">هیچ شیفتێک لەم مانگەدا نییە</td></tr>') +
                '</tbody></table></div>' +
                '<div class="csh-sum"><div>💸 کۆی مووچەی مانگ: <b style="color:var(--danger);">' + wageSum.toLocaleString('en-US') + ' دینار</b></div>' +
                '<div>📅 ژمارەی شیفتی تەواو: <b>' + closedCount + '</b></div>' +
                '<div>🛒 فرۆشتن: <b style="color:var(--success);">' + salesTotal.toLocaleString('en-US') + ' دینار</b> (' + mine.length + ' وەسڵ)</div></div></div>';
        }).join('');
    }

    /* ---------- گرێدان بە فەنکشنە ئەسڵییەکان ---------- */
    const _switchTab = window.switchTab;
    window.switchTab = function (tabId) {
        const s = getSession();
        if (!s) { applySession(); return; }
        if (s.role !== 'owner' && ADMIN_TABS.includes(tabId)) { toast('ئەم بەشە تەنها بۆ خاوەنکارە!', 'error'); return; }
        _switchTab(tabId);
        if (tabId === 'tab-cashiers') CSH.render();
    };

    window.openLockModal = function () {
        const s = getSession();
        if (!s) { applySession(); return; }
        if (s.role === 'owner') {
            if (hasUnsavedSale() && !confirm('⚠️ وەسڵی فرۆشتنەکەت سەیڤ نەکردووە!\nدڵنیای دەتەوێت دەربچیت؟')) return;
            logoutNow();
        } else {
            cashierClose();
        }
    };

    const _processSale = window.processSale;
    window.processSale = function () {
        const s = getSession();
        if (!s) { applySession(); return; }
        ensureDayOpen();
        const before = load('khalkhalanSalesData', []);
        const t0 = before.length ? before[0].timestamp : null;
        _processSale();
        const after = load('khalkhalanSalesData', []);
        if (after.length && (after.length !== before.length || after[0].timestamp !== t0) && !after[0].cashier) {
            after[0].cashier = s.name;
            after[0].cashierId = s.id;
            localStorage.setItem('khalkhalanSalesData', JSON.stringify(after));
        }
    };

    const _deleteExpense = window.deleteExpense;
    window.deleteExpense = function (idx) {
        const e = getExpenses()[idx];
        const sid = e && e.shiftId;
        _deleteExpense(idx);
        if (sid && !getExpenses().some(x => x.shiftId === sid)) {
            const shifts = getShifts();
            const sh = shifts.find(x => x.id === sid);
            if (sh) { sh.wage = 0; sh.edited = true; saveShifts(shifts); }
        }
    };

    // پاشەکەوت و گەڕاندنەوە: یوزەر و شیفتەکانیش دەگرێتەوە
    window.exportData = function () {
        const data = { receiptsCompare: localStorage.getItem('khalkhalanFull') || "[]", salesData: localStorage.getItem('khalkhalanSalesData') || "[]", debts: localStorage.getItem('khalkhalanDebts') || "{}", companyDebts: localStorage.getItem('khalkhalanCompanyDebts') || "{}", inventory: localStorage.getItem('khalkhalanInventory') || "{}", expenses: localStorage.getItem('khalkhalanExpenses') || "[]", adminPin: localStorage.getItem('khalkhalanAdminPin') || "0000", users: localStorage.getItem(K_USERS) || "[]", shifts: localStorage.getItem(K_SHIFTS) || "[]", expiry: localStorage.getItem('khalkhalanExpiry') || "[]", fx: JSON.stringify((typeof FX_KEYS !== 'undefined' ? FX_KEYS : []).reduce((o, k) => { const v = localStorage.getItem(k); if (v != null) o[k] = v; return o; }, {})) };
        const blob = new Blob([JSON.stringify(data)], { type: "application/json" }); const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = `Khalkhalan_Backup_${new Date().toISOString().split('T')[0]}.json`; link.click(); URL.revokeObjectURL(url);
    };

    window.importData = function (event) {
        const file = event.target.files[0]; if (!file) return;
        if (confirm("ئاگاداربە! داتای ئێستات دەسڕێتەوە و هی ناو فایلەکە دادەنێت. دڵنیای؟")) {
            const reader = new FileReader();
            reader.onload = function (e) {
                try {
                    const parsedData = JSON.parse(e.target.result);
                    if ((parsedData.receiptsCompare || parsedData.receipts) && parsedData.debts) {
                        localStorage.setItem('khalkhalanFull', parsedData.receiptsCompare || parsedData.receipts || "[]");
                        localStorage.setItem('khalkhalanSalesData', parsedData.salesData || "[]");
                        localStorage.setItem('khalkhalanDebts', parsedData.debts);
                        if (parsedData.companyDebts) localStorage.setItem('khalkhalanCompanyDebts', parsedData.companyDebts);
                        if (parsedData.inventory) localStorage.setItem('khalkhalanInventory', parsedData.inventory);
                        if (parsedData.expenses) localStorage.setItem('khalkhalanExpenses', parsedData.expenses);
                        if (parsedData.adminPin) localStorage.setItem('khalkhalanAdminPin', parsedData.adminPin);
                        if (parsedData.users) localStorage.setItem(K_USERS, parsedData.users);
                        if (parsedData.shifts) localStorage.setItem(K_SHIFTS, parsedData.shifts);
                        if (parsedData.expiry) localStorage.setItem('khalkhalanExpiry', parsedData.expiry);
                        if (parsedData.fx) { try { const fx = JSON.parse(parsedData.fx); Object.keys(fx).forEach(k => localStorage.setItem(k, fx[k])); } catch (e) { } }
                        localStorage.removeItem(K_SESSION);
                        alert("داتاکان بە سەرکەوتوویی گەڕێندرانەوە!"); location.reload();
                    } else { alert("فایلەکە هەڵەیە!"); }
                } catch (error) { alert("نەتوانرا فایلەکە بخوێندرێتەوە."); }
            }; reader.readAsText(file);
        } event.target.value = '';
    };

    /* ---------- دەستپێک ---------- */
    buildUI();
    // هەموو جارێک کە پەیجەکە دەکرێتەوە، دەبێت یوزەر و پاسۆرد بنووسرێت
    setSession(null);
    applySession();
})();
/* ================================================================
   پاشەکەوتکردن: هەموو داتاکان لە localStorage ـی ئەم ئامێرەدان (بێ داتابەیس)
   ================================================================ */
function refreshUI() {
    if (typeof renderInventoryTable === 'function') renderInventoryTable();
    if (typeof calculateGeneralStats === 'function') calculateGeneralStats();
    if (typeof renderExpensesTable === 'function') renderExpensesTable();
    if (typeof renderDebtorsList === 'function') renderDebtorsList();
    if (typeof CSH !== 'undefined' && CSH.render) CSH.render();
    if (typeof checkLowStock === 'function') checkLowStock();
    if (typeof renderExpiry === 'function') renderExpiry();
}

// گۆڕینی پاسۆردی خاوەنکار (پێویستی بە پاسۆردی کۆنە)
function changeSystemPasswords() {
    const oldPin = document.getElementById('oldAdminPinSettings').value;
    const newAdmin = document.getElementById('newAdminPinSettings').value.trim();
    const current = String(localStorage.getItem('khalkhalanAdminPin') || '0000').replace(/^"(.*)"$/, '$1');
    if (oldPin !== current) return alert("پاسۆردی کۆن هەڵەیە!");
    if (newAdmin === "") return alert("تکایە پاسۆردی نوێ بنووسە!");
    if (newAdmin.length < 3) return alert("پاسۆردی نوێ زۆر کورتە!");
    localStorage.setItem('khalkhalanAdminPin', newAdmin);
    if (typeof FX !== 'undefined') FX.logAct('session', 'گۆڕینی پاسۆردی خاوەنکار', '');
    alert("پاسۆردی خاوەنکار بە سەرکەوتوویی گۆڕدرا!");
    document.getElementById('oldAdminPinSettings').value = "";
    document.getElementById('newAdminPinSettings').value = "";
}
/* ================================================================
   ئێکسپایەر (بەرواری بەسەرچوون) + کردنەوەی قەرزی کۆمپانیا — زیادکراو
   ================================================================ */
const EXPIRY_SOON_DAYS = 30;

function getExpiryList() { try { return JSON.parse(localStorage.getItem('khalkhalanExpiry')) || []; } catch (e) { return []; } }
function saveExpiryList(list) { localStorage.setItem('khalkhalanExpiry', JSON.stringify(list)); renderExpiry(); }

function expiryDaysLeft(dateStr) {
    const p = String(dateStr || '').split('-').map(Number);
    if (p.length < 3 || p.some(isNaN)) return Infinity;
    const d = new Date(p[0], p[1] - 1, p[2]);
    const t = new Date(); t.setHours(0, 0, 0, 0);
    return Math.round((d - t) / 86400000);
}
function expiryStatus(days) { return days < 0 ? 'expired' : (days <= EXPIRY_SOON_DAYS ? 'soon' : 'ok'); }
function expiryLabel(days) {
    if (days < 0) return '❌ ' + Math.abs(days) + ' ڕۆژە بەسەرچووە';
    if (days === 0) return '❌ ئەمڕۆ بەسەردەچێت';
    if (days <= EXPIRY_SOON_DAYS) return '⚠️ ' + days + ' ڕۆژی ماوە';
    return '🟢 ' + days + ' ڕۆژی ماوە';
}
function expiryAlertCount() { return getExpiryList().filter(x => expiryDaysLeft(x.date) <= EXPIRY_SOON_DAYS).length; }

function searchExpiryItem(inputElem) {
    const raw = inputElem.value.trim();
    const val = raw.toLowerCase();
    const listDiv = document.getElementById('expItemList');
    listDiv.innerHTML = '';
    if (!val) { listDiv.style.display = 'none'; return; }
    const inv = getInventory();
    const exactKey = findInvKey(inv, raw);
    if (exactKey) { inputElem.value = exactKey; document.getElementById('expItemName').value = inv[exactKey].name || ''; listDiv.style.display = 'none'; return; }
    const nval = normCode(val);
    const matches = Object.keys(inv).filter(c =>
        (nval && c.toLowerCase().includes(nval)) || (inv[c].name || '').toLowerCase().includes(val)
    ).slice(0, 30);
    if (!matches.length) { listDiv.style.display = 'none'; return; }
    matches.forEach(code => {
        const div = document.createElement('div');
        div.innerHTML = `<span>${escHtml(inv[code].name)} - <span style="color:#888;">${escHtml(code)}</span></span>`;
        div.onmousedown = () => {
            inputElem.value = code;
            document.getElementById('expItemName').value = inv[code].name || '';
            listDiv.style.display = 'none';
            document.getElementById('expItemDate').focus();
        };
        listDiv.appendChild(div);
    });
    listDiv.style.display = 'block';
}

function saveExpiryItem() {
    const code = document.getElementById('expItemCode').value.trim();
    const inv = getInventory();
    let name = document.getElementById('expItemName').value.trim();
    if (!name && code && inv[code]) name = inv[code].name;
    if (!name) name = code;
    const date = document.getElementById('expItemDate').value;
    const qtyRaw = document.getElementById('expItemQty').value.trim();
    const note = document.getElementById('expItemNote').value.trim();
    if (!name) return alert('تکایە ناو یان کۆدی کاڵا بنووسە!');
    if (!date) return alert('تکایە بەرواری بەسەرچوون دیاری بکە!');
    const list = getExpiryList();
    list.push({
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        code: code, name: name, qty: qtyRaw === '' ? null : parseFloat(qtyRaw),
        date: date, note: note, added: Date.now()
    });
    saveExpiryList(list);
    ['expItemCode', 'expItemName', 'expItemDate', 'expItemQty', 'expItemNote'].forEach(id => { document.getElementById(id).value = ''; });
    alert('بەرواری بەسەرچوون تۆمارکرا!');
}

function deleteExpiryItem(id) {
    if (!confirm('دڵنیای لە سڕینەوەی ئەم تۆمارە؟ (بۆ نموونە کاڵاکە فرۆشراوە یان لابراوە)')) return;
    saveExpiryList(getExpiryList().filter(x => x.id !== id));
}

function renderExpiry() {
    const list = getExpiryList().map(x => Object.assign({}, x, { days: expiryDaysLeft(x.date) }));
    let expired = 0, soon = 0;
    list.forEach(x => { const s = expiryStatus(x.days); if (s === 'expired') expired++; else if (s === 'soon') soon++; });

    const cb = document.getElementById('expiryCardBadge');
    if (cb) {
        const n = expired + soon;
        cb.textContent = n;
        cb.style.display = n ? 'flex' : 'none';
        cb.classList.toggle('danger', expired > 0);
    }
    if (typeof checkLowStock === 'function') checkLowStock();

    const sum = document.getElementById('expirySummary');
    if (sum) sum.innerHTML =
        `<span class="exp-chip">📦 کۆی تۆمار: <b>${list.length}</b></span>` +
        `<span class="exp-chip red">❌ بەسەرچووە: <b>${expired}</b></span>` +
        `<span class="exp-chip amber">⚠️ نزیکە (${EXPIRY_SOON_DAYS} ڕۆژ): <b>${soon}</b></span>`;

    const tbody = document.getElementById('expiryTableBody');
    if (!tbody) return;
    const q = ((document.getElementById('expirySearch') || {}).value || '').trim().toLowerCase();
    const f = (document.getElementById('expiryFilter') || {}).value || 'all';
    const rows = list
        .filter(x => !q || (x.name || '').toLowerCase().includes(q) || (x.code || '').toLowerCase().includes(q))
        .filter(x => f === 'all' || expiryStatus(x.days) === f)
        .sort((a, b) => a.days - b.days);

    tbody.innerHTML = rows.map(x => {
        const s = expiryStatus(x.days);
        const color = s === 'expired' ? 'var(--danger)' : s === 'soon' ? 'var(--warning)' : 'var(--success)';
        const bg = s === 'expired' ? 'background-color:rgba(239,68,68,.1);' : s === 'soon' ? 'background-color:rgba(245,158,11,.08);' : '';
        const note = x.note ? `<div style="font-size:11px; opacity:.6; font-weight:normal;">${escHtml(x.note)}</div>` : '';
        return `<tr style="${bg}"><td style="font-weight:bold;">${escHtml(x.name)}${note}</td>` +
            `<td>${x.qty == null ? '-' : x.qty}</td>` +
            `<td style="direction:ltr; font-weight:bold;">${escHtml(x.date)}</td>` +
            `<td style="font-weight:bold; color:${color}; font-size:12px;">${expiryLabel(x.days)}</td>` +
            `<td><button class="btn-delete-row" onclick="deleteExpiryItem('${escHtml(x.id)}')">🗑️</button></td></tr>`;
    }).join('') || '<tr><td colspan="5" style="color:#999; padding:15px;">هیچ تۆمارێک نییە</td></tr>';
}

// زەنگەکە: کەمی مەخزەن + ئێکسپایەر پێکەوە
(function hookExpiryIntoBell() {
    const _check = checkLowStock;
    window.checkLowStock = function () {
        _check();
        const badge = document.getElementById('lowStockBadge');
        if (!badge) return;
        const n = (parseInt(badge.innerText, 10) || 0) + expiryAlertCount();
        badge.innerText = n;
        badge.style.display = n > 0 ? 'inline-block' : 'none';
    };
    const _open = openLowStockModal;
    window.openLowStockModal = function () {
        _open();
        const box = document.getElementById('expiryAlertBox');
        if (!box) return;
        const items = getExpiryList()
            .map(x => Object.assign({}, x, { days: expiryDaysLeft(x.date) }))
            .filter(x => x.days <= EXPIRY_SOON_DAYS)
            .sort((a, b) => a.days - b.days);
        if (!items.length) { box.innerHTML = ''; return; }
        box.innerHTML =
            '<h4 style="text-align:center; color:var(--warning); margin:16px 0 8px;">⏳ ئێکسپایەری نزیک و بەسەرچوو</h4>' +
            '<div style="max-height:220px; overflow-y:auto; border:1px solid var(--border-color); border-radius:8px; padding:5px; background:var(--input-bg);">' +
            '<table class="data-table" style="margin:0;"><thead><tr><th>ناوی کاڵا</th><th>دۆخ</th></tr></thead><tbody>' +
            items.map(x => `<tr><td style="font-weight:bold;">${escHtml(x.name)}</td><td style="font-weight:bold; font-size:12px; color:${x.days < 0 ? 'var(--danger)' : 'var(--warning)'};">${expiryLabel(x.days)}</td></tr>`).join('') +
            '</tbody></table></div>';
    };
})();

// کارتی قەرزی کڕیار / کۆمپانیا ڕاستەوخۆ دۆخی خۆیان دەکەنەوە
function openDebts(mode) {
    switchTab('tab-debts');
    const tab = document.getElementById('tab-debts');
    if (!tab || !tab.classList.contains('active')) return;
    const radio = document.getElementById(mode === 'company' ? 'modeCompany' : 'modeCustomer');
    if (radio) radio.checked = true;
    switchDebtMode(mode === 'company' ? 'company' : 'customer');
}

renderExpiry();

/* ================================================================
   ئاگادارکردنەوەی کاتی فرۆشتن: بڕی زیاتر لە مەخزەن + کاڵای بەسەرچوو
   ================================================================ */
function playAlertBeep() {
    try {
        if (!window._saleAudioCtx) window._saleAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
        const ctx = window._saleAudioCtx;
        [0, 0.22].forEach(t => {
            const o = ctx.createOscillator(), g = ctx.createGain();
            o.type = 'square'; o.frequency.value = 330;
            g.gain.setValueAtTime(0.12, ctx.currentTime + t);
            g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.18);
            o.connect(g); g.connect(ctx.destination);
            o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.2);
        });
    } catch (e) { }
}

// پەنجەرەی ئاگادارکردنەوەی سوور (kind: 'danger' یان 'warn')
function showSaleAlert(kind, title, html) {
    let m = document.getElementById('saleAlertModal');
    if (!m) {
        m = document.createElement('div');
        m.id = 'saleAlertModal';
        m.innerHTML = '<div class="sa-box"><div class="sa-icon"></div><h3 class="sa-title"></h3><div class="sa-body"></div><button type="button" class="btn sa-ok">باشە، تێگەیشتم</button></div>';
        document.body.appendChild(m);
        const close = () => { m.classList.remove('show'); if (m._restore) { try { m._restore.focus(); } catch (e) { } } };
        m.querySelector('.sa-ok').onclick = close;
        m.addEventListener('click', e => { if (e.target === m) close(); });
        document.addEventListener('keydown', e => {
            if (!m.classList.contains('show')) return;
            if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
        }, true);
    }
    m.className = kind === 'warn' ? 'warn' : 'danger';
    m.querySelector('.sa-icon').textContent = kind === 'warn' ? '⚠️' : '⛔';
    m.querySelector('.sa-title').textContent = title;
    m.querySelector('.sa-body').innerHTML = html;
    m._restore = document.activeElement;
    void m.offsetWidth;
    m.classList.add('show');
    playAlertBeep();
    setTimeout(() => m.querySelector('.sa-ok').focus(), 30);
}

function salesRowInvKey(row, inv) {
    const input = row.querySelector('.item-code-input');
    if (!input || !input.getAttribute('data-item-name')) return null;
    const v = input.value.trim();
    if (!v) return null;
    const nm = cleanSaleName(input.getAttribute('data-item-name'));
    return findInvKey(inv, v) || findPackKey(inv, v) || Object.keys(inv).find(k => inv[k].name === nm) || null;
}

function cleanSaleName(n) { return String(n || '').replace(' (گەڕاوە)', '').replace(' (دەستە)', '').replace(/\s*\([٠-٩0-9]+%\s*داشکاندن\)/, '').trim(); }

function expiredRecordsFor(code, name) {
    return getExpiryList().filter(x => expiryDaysLeft(x.date) < 0 &&
        ((x.code && codeKey(x.code) === codeKey(code)) || (!x.code && name && x.name === name)));
}

let _stockAlertTimer = null;
const _stockAlerted = {};

function checkSalesRows() {
    const inv = getInventory();
    const rows = Array.from(document.querySelectorAll('#itemsBodySales tr'));
    const need = {}, info = [];
    rows.forEach(row => {
        const key = isReturnMode ? null : salesRowInvKey(row, inv);
        const qtyStr = row.querySelector('.qty').value;
        const qty = qtyStr === '' ? 1 : unformat(qtyStr);
        const mult = parseFloat(row.getAttribute('data-multiplier')) || 1;
        info.push({ row, key, base: qty * mult });
        if (key) need[key] = (need[key] || 0) + qty * mult;
    });

    const over = [];
    info.forEach(({ row, key }) => {
        let msg = '';
        row.classList.remove('row-stock-warn', 'row-expired');
        if (key) {
            const it = inv[key];
            if (expiredRecordsFor(key, it.name).length) {
                row.classList.add('row-expired');
                msg = '⛔ ئەم کاڵایە بەسەرچووە (ئێکسپایەر)!';
            } else if (it.qty !== undefined && need[key] > it.qty) {
                row.classList.add('row-stock-warn');
                msg = `⚠️ تەنها ${it.qty} عەدەد ماوە، تۆ ${need[key]} عەدەدت نووسیوە`;
            }
        }
        let el = row.querySelector('.sale-row-msg');
        if (msg) {
            if (!el) { el = document.createElement('div'); el.className = 'sale-row-msg'; row.querySelector('.item-name-input').parentNode.appendChild(el); }
            el.textContent = msg;
        } else if (el) el.remove();
    });

    Object.keys(need).forEach(key => {
        const it = inv[key];
        if (it.qty !== undefined && need[key] > it.qty) {
            if (_stockAlerted[key] !== need[key]) over.push({ key, name: it.name, have: it.qty, want: need[key] });
        } else delete _stockAlerted[key];
    });

    clearTimeout(_stockAlertTimer);
    if (over.length) {
        _stockAlertTimer = setTimeout(() => {
            over.forEach(o => { _stockAlerted[o.key] = o.want; });
            showSaleAlert('warn', 'بڕی داواکراو لە مەخزەن زیاترە!',
                over.map(o => `<div class="sa-line"><b>${escHtml(o.name)}</b><br>لە مەخزەندا تەنها <span class="sa-num">${o.have}</span> عەدەد ماوە، بەڵام تۆ <span class="sa-num">${o.want}</span> عەدەدت نووسیوە بۆ فرۆشتن.</div>`).join(''));
        }, 700);
    }
}

(function hookSalesAlerts() {
    const _calc = calculateAllSales;
    window.calculateAllSales = function () { _calc(); try { checkSalesRows(); } catch (e) { console.log(e); } };

    const _preview = previewMatch;
    window.previewMatch = function (inputElem, code, name, sellPrice, buyPrice, discount, tableType, isPack, multiplier) {
        _preview.apply(this, arguments);
        if (tableType !== 'sales' || isReturnMode) return;
        const row = inputElem.closest('tr');
        const inv = getInventory();
        const key = salesRowInvKey(row, inv);
        if (!key || row.getAttribute('data-exp-alerted') === key) return;
        const recs = expiredRecordsFor(key, inv[key].name);
        if (!recs.length) return;
        row.setAttribute('data-exp-alerted', key);
        showSaleAlert('danger', 'ئاگاداربە! ئەم کاڵایە بەسەرچووە',
            `<div class="sa-line"><b>${escHtml(inv[key].name)}</b></div>` +
            recs.map(r => `<div class="sa-line">بەرواری بەسەرچوون: <span class="sa-num" dir="ltr">${escHtml(r.date)}</span> — ${Math.abs(expiryDaysLeft(r.date))} ڕۆژە بەسەرچووە${r.qty != null ? ' (' + r.qty + ' عەدەد)' : ''}</div>`).join('') +
            '<div class="sa-hint">نابێت ئەم کاڵایە بفرۆشرێت. ئەگەر بارە بەسەرچووەکەت لابردووە، لە تابی «ئێکسپایەر» تۆمارەکەی بسڕەوە.</div>');
    };

    const _sale = window.processSale;
    window.processSale = function () {
        if (!isSaleProcessed && !isReturnMode) {
            const inv = getInventory();
            const bad = [];
            document.querySelectorAll('#itemsBodySales tr').forEach(row => {
                const key = salesRowInvKey(row, inv);
                if (key && expiredRecordsFor(key, inv[key].name).length && !bad.includes(inv[key].name)) bad.push(inv[key].name);
            });
            if (bad.length && !confirm('⛔ ئەم کاڵایانە بەسەرچوون (ئێکسپایەر):\n' + bad.join('\n') + '\n\nنابێت بفرۆشرێن! دڵنیای هەر دەتەوێت بیانفرۆشیت؟')) return;
        }
        _sale.apply(this, arguments);
    };
})();

/* ================================================================
   بەرواری بەسەرچوون لە کاتی داخڵکردنی کاڵا (یەک شوێن)
   ================================================================ */
function addExpiryRecord(code, name, qty, date, note) {
    if (!date) return;
    const list = getExpiryList();
    list.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), code: code || '', name: name || code, qty: (qty === undefined || qty === null || isNaN(qty)) ? null : qty, date: date, note: note || '', added: Date.now() });
    saveExpiryList(list);
}

(function hookEntryExpiry() {
    const _saveItem = saveInventoryItem;
    window.saveInventoryItem = function () {
        const dEl = document.getElementById('invExpiry');
        const date = dEl ? dEl.value : '';
        const code = findInvKey(getInventory(), document.getElementById('invCode').value) || normCode(document.getElementById('invCode').value);
        const name = document.getElementById('invName').value.trim();
        const qv = document.getElementById('invQty').value.trim();
        const before = Object.keys(getInventory());
        _saveItem.apply(this, arguments);
        const saved = document.getElementById('invName').value === '' && name !== '';
        if (!saved || !date) return;
        let finalCode = code;
        if (!finalCode) finalCode = Object.keys(getInventory()).find(k => !before.includes(k)) || '';
        addExpiryRecord(finalCode, name, qv === '' ? null : parseFloat(qv), date, 'ناساندنی کاڵا');
        dEl.value = '';
    };

    const _saveQty = saveEmpInventoryQty;
    window.saveEmpInventoryQty = function () {
        const dEl = document.getElementById('empInvExpiry');
        const date = dEl ? dEl.value : '';
        const inv = getInventory();
        const code = findInvKey(inv, document.getElementById('empInvCode').value) || normCode(document.getElementById('empInvCode').value);
        const qv = document.getElementById('empInvQty').value.trim();
        const name = inv[code] ? inv[code].name : '';
        _saveQty.apply(this, arguments);
        const saved = document.getElementById('empInvQty').value === '' && qv !== '';
        if (!saved || !date) return;
        addExpiryRecord(code, name, parseFloat(qv), date, 'هاتووی کۆگا');
        dEl.value = '';
    };
})();

/* ================================================================
   سەرپەڕەی جوانی ناو تابەکان (هەمان ڕەنگ و ئایکۆنی کارتەکان)
   ================================================================ */
(function tabHeroes() {
    function cardFor(tabId, mode) {
        return Array.from(document.querySelectorAll('#mainDashboard .menu-card')).find(c => {
            const o = c.getAttribute('onclick') || '';
            if (tabId === 'tab-debts') return o.indexOf("openDebts('" + (mode || 'customer') + "')") !== -1;
            return o.indexOf("'" + tabId + "'") !== -1;
        });
    }
    window.setTabHero = function (tabId, mode) {
        const tab = document.getElementById(tabId);
        const card = cardFor(tabId, mode);
        if (!tab || !card) return;
        let hero = tab.querySelector(':scope > .tab-hero');
        if (!hero) {
            hero = document.createElement('div');
            hero.className = 'tab-hero';
            hero.innerHTML = '<div class="tab-hero-icon"></div><div class="tab-hero-text"><h2></h2><p></p></div>';
            tab.insertBefore(hero, tab.firstChild);
            const back = tab.querySelector(':scope > .back-home-btn');
            if (back) { back.innerHTML = '<span>🏠</span> سەرەتا'; hero.appendChild(back); }
        }
        const c = getComputedStyle(card).getPropertyValue('--c').trim() || '#0f766e';
        tab.style.setProperty('--c', c);
        const icon = card.querySelector('.icon');
        hero.querySelector('.tab-hero-icon').innerHTML = icon ? icon.innerHTML : '';
        hero.querySelector('h2').textContent = (card.querySelector('h3') || {}).textContent || '';
        hero.querySelector('p').textContent = (card.querySelector('.desc') || {}).textContent || '';
    };
    const _sw = window.switchTab;
    window.switchTab = function (tabId) {
        _sw.apply(this, arguments);
        const t = document.getElementById(tabId);
        if (t && t.classList.contains('active')) setTabHero(tabId);
    };
    const _mode = switchDebtMode;
    window.switchDebtMode = function (mode) {
        _mode.apply(this, arguments);
        setTabHero('tab-debts', mode);
    };
})();

/* ================================================================
   features.js — تایبەتمەندییە زیادکراوەکان (دوای script.js بار دەبێت)
   پارەدان و باقی، ژماردنی قاسە، تۆماری چالاکی، وەسڵی کڕین، جەردکردن،
   نرخی کۆمەڵ، نرخی دۆلار، مێژووی نرخ، واتسئاپ، خاڵ، گەڕان لە وەسڵ،
   گەڕاندنەوە لەسەر وەسڵ، چارت، PDF، باکئەپی خۆکار، دۆخی کڵاود
   ================================================================ */

// ئەم کلیلانە لە باکئەپدا (exportData لە script.js) بەکاردێن
const FX_KEYS = ['khalkhalanActivity', 'khalkhalanPriceHistory', 'khalkhalanPurchases', 'khalkhalanCustomers', 'khalkhalanStocktakes', 'khalkhalanSettings'];

const FX = (function () {
    'use strict';

    const K = {
        act: 'khalkhalanActivity', ph: 'khalkhalanPriceHistory', pur: 'khalkhalanPurchases',
        cust: 'khalkhalanCustomers', st: 'khalkhalanStocktakes', set: 'khalkhalanSettings',
        sales: 'khalkhalanSalesData', debts: 'khalkhalanDebts', cdebts: 'khalkhalanCompanyDebts',
        shifts: 'khalkhalanShifts', session: 'khalkhalanSession'
    };
    const SHOP = 'مارکێتی خاڵخاڵان';
    let pending = 0, syncTimer = null; // دۆخی ناردن بۆ کڵاود (لە سەرەوە بۆ ئەوەی پێش بەکارهێنان ئامادە بێت)

    /* ---------------- یارمەتیدەرەکان ---------------- */
    const $ = id => document.getElementById(id);
    const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } };
    const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));
    const esc = s => escHtml(s == null ? '' : String(s));
    const num = n => Math.round(n || 0).toLocaleString('en-US');
    const toast = (m, t) => (window.showToast ? window.showToast(m, t) : alert(m));
    const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const session = () => load(K.session, null);
    const who = () => { const s = session(); return s ? s.name : '—'; };
    const pad = n => String(n).padStart(2, '0');
    const dateStr = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    const todayStr = () => dateStr(new Date());
    const dayStart = s => { const p = String(s).split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]).getTime(); };
    const fmtTs = ts => { const d = new Date(ts); return d.toLocaleDateString('en-GB') + ' ' + d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }); };
    const rcNo = rec => String(rec.timestamp).slice(-6);
    const cleanName = n => String(n || '').replace(' (گەڕاوە)', '').replace(' (دەستە)', '').replace(/\s*\([٠-٩0-9]+%\s*داشکاندن\)/, '').trim();
    const roundTo = (x, r) => r > 0 ? Math.round(x / r) * r : Math.round(x);
    const PAY_LABEL = { cash: '💵 کاش', card: '💳 کارت', debt: '📒 قەرز' };
    const payOf = rec => (rec.payment && rec.payment.type) || 'cash';

    function settings() {
        return Object.assign({ cashFloat: 0, pointsPer: 1, pointValue: 50, autoBackup: true, usdRate: 0, usdRound: 250, orderPhone: '' }, load(K.set, {}));
    }
    function saveSetting(patch) { save(K.set, Object.assign(load(K.set, {}), patch)); }

    // ژمارەی مۆبایلی عێراقی → فۆرماتی نێودەوڵەتی بۆ واتسئاپ
    function waPhone(raw) {
        let d = String(raw || '').replace(/[٠-٩]/g, c => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/\D/g, '');
        if (!d) return '';
        if (d.startsWith('00')) d = d.slice(2);
        if (d.startsWith('0')) d = '964' + d.slice(1);
        else if (d.length === 10 && d.startsWith('7')) d = '964' + d;
        return d;
    }
    function openWA(phone, text) {
        const p = waPhone(phone);
        window.open('https://wa.me/' + (p || '') + '?text=' + encodeURIComponent(text), '_blank');
    }

    /* ---------------- پەنجەرەی گشتی ---------------- */
    function modal(html, wide) {
        let m = $('fxModal');
        if (!m) {
            m = document.createElement('div');
            m.id = 'fxModal';
            m.innerHTML = '<div class="fx-modal-box"></div>';
            m.addEventListener('click', e => { if (e.target === m) closeModal(); });
            document.body.appendChild(m);
        }
        const box = m.querySelector('.fx-modal-box');
        box.classList.toggle('wide', !!wide);
        box.innerHTML = html;
        m.classList.add('show');
        return box;
    }
    function closeModal() { const m = $('fxModal'); if (m) m.classList.remove('show'); }

    // لیستی پێشنیاری کاڵا (بۆ هەموو فۆڕمە نوێیەکان)
    function invSuggest(input, listId, onPick) {
        const raw = input.value.trim(), val = raw.toLowerCase(), nval = normCode(val);
        const list = $(listId);
        list.innerHTML = '';
        if (!val) { list.style.display = 'none'; return; }
        const inv = getInventory();
        const codes = Object.keys(inv).filter(c => (nval && c.toLowerCase().includes(nval)) || (inv[c].name || '').toLowerCase().includes(val) || (inv[c].packCode && codeKey(inv[c].packCode) === codeKey(raw))).slice(0, 30);
        if (!codes.length) { list.style.display = 'none'; return; }
        codes.forEach(code => {
            const it = inv[code];
            const div = document.createElement('div');
            div.innerHTML = `<span>${esc(it.name)} - <span style="color:#888;">${esc(code)}</span>${it.qty !== undefined ? ` <small style="color:#999;">(${it.qty})</small>` : ''}</span>`;
            div.onmousedown = () => { list.style.display = 'none'; onPick(code); };
            list.appendChild(div);
        });
        list.style.display = 'block';
    }
    function findInvCode(raw) {
        const inv = getInventory();
        const v = String(raw || '').trim(), lv = v.toLowerCase();
        if (!v) return null;
        return findInvKey(inv, v) || findPackKey(inv, v) || Object.keys(inv).find(k => (inv[k].name || '').toLowerCase() === lv) || null;
    }

    /* ================================================================
       ٣. تۆماری چالاکی
       ================================================================ */
    function logAct(type, action, details, user) {
        const list = load(K.act, []);
        list.unshift({ ts: Date.now(), user: user || who(), type: type, action: action, details: details || '' });
        if (list.length > 2000) list.length = 2000;
        save(K.act, list);
    }
    const ACT_ICON = { sale: '🛒', stock: '📦', price: '💲', money: '💸', delete: '🗑️', session: '🔐' };

    function renderActivity() {
        const body = $('acBody'); if (!body) return;
        const list = load(K.act, []);
        const uSel = $('acUser');
        const prev = uSel.value || 'all';
        const users = [...new Set(list.map(a => a.user))];
        uSel.innerHTML = '<option value="all">هەمووان</option>' + users.map(u => `<option value="${esc(u)}">${esc(u)}</option>`).join('');
        uSel.value = users.includes(prev) ? prev : 'all';
        const d = $('acDate').value, t = $('acType').value, q = $('acSearch').value.trim().toLowerCase();
        const from = d ? dayStart(d) : 0, to = d ? from + 86400000 : Infinity;
        const rows = list.filter(a => a.ts >= from && a.ts < to && (uSel.value === 'all' || a.user === uSel.value) && (t === 'all' || a.type === t) &&
            (!q || (a.action + ' ' + a.details + ' ' + a.user).toLowerCase().includes(q))).slice(0, 400);
        body.innerHTML = rows.map(a => `<tr><td style="direction:ltr; font-size:12px;">${fmtTs(a.ts)}</td><td><b>${esc(a.user)}</b></td><td>${ACT_ICON[a.type] || '•'} ${esc(a.action)}</td><td style="text-align:right; font-size:12.5px;">${esc(a.details)}</td></tr>`).join('') ||
            '<tr><td colspan="4" style="color:#999;">هیچ چالاکییەک نییە</td></tr>';
    }

    /* ================================================================
       ٩. مێژووی نرخ
       ================================================================ */
    function recordPrice(code, name, oldBuy, oldSell, buy, sell, source) {
        oldBuy = oldBuy || 0; oldSell = oldSell || 0; buy = buy || 0; sell = sell || 0;
        if (oldBuy === buy && oldSell === sell) return;
        const h = load(K.ph, {});
        const arr = h[code] || (h[code] = []);
        arr.unshift({ ts: Date.now(), name: name, oldBuy: oldBuy, oldSell: oldSell, buy: buy, sell: sell, by: who(), source: source || '' });
        if (arr.length > 50) arr.length = 50;
        save(K.ph, h);
        const parts = [];
        if (oldSell !== sell) parts.push(`فرۆشتن لە ${num(oldSell)} بۆ ${num(sell)}`);
        if (oldBuy !== buy) parts.push(`کڕین لە ${num(oldBuy)} بۆ ${num(buy)}`);
        logAct('price', 'گۆڕینی نرخ', `${name}: ${parts.join('، ')}${source ? ' (' + source + ')' : ''}`);
    }

    function phSearch(input, ev) {
        invSuggest(input, 'phItemList', code => { input.value = code; renderPriceHistory(code); });
        if (ev && !ev.isTrusted) { const c = findInvCode(input.value); if (c) renderPriceHistory(c); }
    }
    function renderPriceHistory(code) {
        const inv = getInventory(), it = inv[code];
        const arr = (load(K.ph, {})[code]) || [];
        const box = $('phResult');
        const head = it ? `<div class="fx-pill-row"><span class="exp-chip">📦 ${esc(it.name)}</span><span class="exp-chip">کڕین: <b>${num(it.buyPrice)}</b></span><span class="exp-chip">فرۆشتن: <b>${num(it.sellPrice)}</b></span></div>` : '';
        box.innerHTML = head + (arr.length ? `<div class="table-responsive"><table class="data-table"><thead><tr><th>کات</th><th>کڕین</th><th>فرۆشتن</th><th>کێ</th><th>سەرچاوە</th></tr></thead><tbody>` +
            arr.map(h => `<tr><td style="direction:ltr; font-size:12px;">${fmtTs(h.ts)}</td><td>${h.oldBuy !== h.buy ? `<s style="opacity:.5">${num(h.oldBuy)}</s> ${num(h.buy)}` : num(h.buy)}</td><td>${h.oldSell !== h.sell ? `<s style="opacity:.5">${num(h.oldSell)}</s> <b>${num(h.sell)}</b>` : num(h.sell)}</td><td>${esc(h.by)}</td><td style="font-size:12px;">${esc(h.source)}</td></tr>`).join('') +
            '</tbody></table></div>' : '<p class="fx-hint" style="text-align:center;">هیچ گۆڕانکارییەکی نرخ بۆ ئەم کاڵایە تۆمار نەکراوە.</p>');
    }

    /* ================================================================
       ٦ + ٨. فۆڕمی کۆگا: سنووری کەمی، نرخی دۆلار، مێژووی نرخ، تۆمار
       ================================================================ */
    const BASE_FIELDS = ['name', 'buyPrice', 'sellPrice', 'qty', 'discount', 'packCode', 'packRatio', 'packSellPrice'];
    function usdRate() { const s = settings(); return s.usdRate > 0 ? s.usdRate : (unformat(($('dollarRateSales') || {}).value) || 150000); }
    function parseUsd(v) { const n = parseFloat(String(v || '').replace(/[^\d.]/g, '')); return isNaN(n) ? 0 : n; }

    (function hookInventoryForm() {
        const prevSave = window.saveInventoryItem;
        window.saveInventoryItem = function () {
            const code = findInvKey(getInventory(), $('invCode').value) || normCode($('invCode').value), name = $('invName').value.trim();
            const minRaw = $('invMinQty').value.trim();
            const uBuy = parseUsd($('invUsdBuy').value), uSell = parseUsd($('invUsdSell').value);
            const qtyRaw = $('invQty').value.trim();
            if (uSell > 0 && !unformat($('invSell').value)) $('invSell').value = num(roundTo(uSell * usdRate() / 100, settings().usdRound));
            if (uBuy > 0 && !unformat($('invBuy').value)) $('invBuy').value = num(uBuy * usdRate() / 100);
            const before = JSON.parse(JSON.stringify(getInventory()));
            prevSave.apply(this, arguments);
            if (!(name && $('invName').value === '')) return; // سەرکەوتوو نەبوو
            const inv = getInventory();
            const finalCode = code && inv[code] ? code : (Object.keys(inv).find(k => !before[k]) || code);
            const it = inv[finalCode]; if (!it) return;
            const old = before[finalCode];
            if (old) Object.keys(old).forEach(k => { if (!BASE_FIELDS.includes(k)) it[k] = old[k]; });
            if (minRaw !== '') { const m = parseFloat(minRaw); if (m > 0) it.minQty = m; else delete it.minQty; }
            if (uBuy > 0) it.usdBuy = uBuy;
            if (uSell > 0) it.usdSell = uSell;
            saveInventory(inv);
            if (old) {
                recordPrice(finalCode, it.name, old.buyPrice, old.sellPrice, it.buyPrice, it.sellPrice, 'بەڕێوەبردنی کۆگا');
                if (qtyRaw !== '') logAct('stock', 'زیادکردنی عەدەد', `${it.name}: +${qtyRaw} (ئێستا ${it.qty})`);
                if (old.name !== it.name) logAct('stock', 'گۆڕینی ناو', `${old.name} ← ${it.name}`);
            } else {
                logAct('stock', 'ناساندنی کاڵای نوێ', `${it.name} — کۆد ${finalCode} — فرۆشتن ${num(it.sellPrice)}${it.qty !== undefined ? ' — عەدەد ' + it.qty : ''}`);
            }
            ['invMinQty', 'invUsdBuy', 'invUsdSell'].forEach(id => { $(id).value = ''; });
        };

        const fill = code => {
            const inv0 = getInventory(), it = inv0[findInvKey(inv0, code) || String(code).trim()];
            $('invMinQty').value = it && it.minQty ? it.minQty : '';
            $('invUsdBuy').value = it && it.usdBuy ? it.usdBuy : '';
            $('invUsdSell').value = it && it.usdSell ? it.usdSell : '';
        };
        const prevAuto = window.autoFillInventory;
        window.autoFillInventory = function (val) { prevAuto.apply(this, arguments); fill(val); };
        const prevEdit = window.editInventoryItem;
        window.editInventoryItem = function (code) { prevEdit.apply(this, arguments); fill(code); };

        const prevDel = window.deleteInventoryItem;
        window.deleteInventoryItem = function (code) {
            const it = getInventory()[code];
            prevDel.apply(this, arguments);
            if (it && !getInventory()[code]) logAct('delete', 'سڕینەوەی کاڵا', `${it.name} — کۆد ${code}${it.qty !== undefined ? ' — عەدەد ' + it.qty : ''}`);
        };

        const prevQty = window.saveEmpInventoryQty;
        window.saveEmpInventoryQty = function () {
            const code = findInvKey(getInventory(), $('empInvCode').value) || normCode($('empInvCode').value), q = $('empInvQty').value.trim();
            prevQty.apply(this, arguments);
            if (q && $('empInvQty').value === '') { const it = getInventory()[code]; if (it) logAct('stock', 'هاتووی کۆگا', `${it.name}: +${q} (ئێستا ${it.qty})`); }
        };
    })();

    /* ---------------- تۆماری کارەکانی تر ---------------- */
    (function hookLogs() {
        const wrapCount = (fn, getLen, onChange) => {
            const prev = window[fn];
            if (typeof prev !== 'function') return;
            window[fn] = function () {
                const a = getLen();
                const ctx = { args: arguments, snap: a };
                const r = prev.apply(this, arguments);
                onChange(ctx, getLen());
                return r;
            };
        };
        // خەرجی
        wrapCount('saveExpense', () => getExpenses(), (c, after) => {
            if (after.length > c.snap.length) { const e = after.find(x => !c.snap.some(y => y.timestamp === x.timestamp && y.name === x.name)) || after[0]; logAct('money', 'خەرجی نوێ', `${e.name}: ${num(e.amount)} دینار`); }
        });
        wrapCount('deleteExpense', () => getExpenses(), (c, after) => {
            if (after.length < c.snap.length) { const e = c.snap[c.args[0]]; if (e) logAct('delete', 'سڕینەوەی خەرجی', `${e.name}: ${num(e.amount)} دینار`); }
        });
        // قەرز
        const prevDebt = window.saveDebtTransaction;
        window.saveDebtTransaction = function () {
            const name = $('debtorName').value.trim(), amt = $('debtAmount').value;
            const type = (document.querySelector('input[name="debtType"]:checked') || {}).value;
            const cur = (document.querySelector('input[name="debtCurrency"]:checked') || {}).value;
            const mode = currentDebtMode;
            prevDebt.apply(this, arguments);
            if (name && $('debtorName').value === '') logAct('money', mode === 'customer' ? (type === 'add' ? 'قەرزی کڕیار' : 'پارەدانەوەی کڕیار') : (type === 'add' ? 'قەرزی کۆمپانیا' : 'دانەوەی قەرزی کۆمپانیا'), `${name}: ${amt} ${cur === 'USD' ? 'دۆلار' : 'دینار'}`);
        };
        const prevQuick = window.submitQuickDebt;
        window.submitQuickDebt = function (name) {
            const d0 = (getDebts()[name] || { history: [] }).history.length;
            const amt = ($('quickAmount') || {}).value, cur = ($('quickCurrency') || {}).value, act = currentQuickAction;
            prevQuick.apply(this, arguments);
            if ((getDebts()[name] || { history: [] }).history.length > d0) logAct('money', act === 'add' ? 'قەرزی نوێ' : 'پارەدانەوە', `${name}: ${amt} ${cur === 'USD' ? 'دۆلار' : 'دینار'} (${currentDebtMode === 'customer' ? 'کڕیار' : 'کۆمپانیا'})`);
        };
        const prevDelDebtor = window.deleteDebtor;
        window.deleteDebtor = function (event, name) {
            prevDelDebtor.apply(this, arguments);
            if (!getDebts()[name]) logAct('delete', 'سڕینەوەی حیسابی قەرز', name);
        };
        // ئۆفەر
        ['addToOffers', 'removeFromOffers'].forEach(fn => {
            const prev = window[fn]; if (typeof prev !== 'function') return;
            window[fn] = function (code) {
                const it = getInventory()[code];
                prev.apply(this, arguments);
                const after = getInventory()[code];
                if (it && after && (it.discount || 0) !== (after.discount || 0)) logAct('price', fn === 'addToOffers' ? 'خستنە ئۆفەر' : 'لابردن لە ئۆفەر', `${it.name}: داشکاندن ${it.discount || 0}% بۆ ${after.discount || 0}%`);
            };
        });
        const prevUpd = window.updateOfferDiscount;
        if (typeof prevUpd === 'function') window.updateOfferDiscount = function (code) {
            const it = getInventory()[code];
            prevUpd.apply(this, arguments);
            const after = getInventory()[code];
            if (it && after && (it.discount || 0) !== (after.discount || 0)) logAct('price', 'گۆڕینی داشکاندن', `${it.name}: ${it.discount || 0}% بۆ ${after.discount || 0}%`);
        };
        // ئێکسپایەر
        const prevExpDel = window.deleteExpiryItem;
        window.deleteExpiryItem = function (id) {
            const x = getExpiryList().find(e => e.id === id);
            prevExpDel.apply(this, arguments);
            if (x && !getExpiryList().some(e => e.id === id)) logAct('delete', 'سڕینەوەی ئێکسپایەر', `${x.name} — ${x.date}`);
        };
    })();

    /* ---------------- چوونەژوورەوە / دەرچوون ---------------- */
    const loadedAt = Date.now();
    (function hookSessionStorage() {
        const setI = localStorage.setItem, remI = localStorage.removeItem;
        localStorage.setItem = function (k, v) {
            const prev = k === K.session ? localStorage.getItem(k) : null;
            setI.apply(this, arguments);
            if (k === K.session && v && v !== prev) {
                try {
                    const s = JSON.parse(v);
                    logAct('session', 'چوونەژوورەوە', s.role === 'owner' ? 'خاوەنکار' : 'کاشێر — شیفت دەستی پێکرد', s.name);
                    if (s.role === 'owner') setTimeout(autoBackupCheck, 900);
                } catch (e) { }
            }
            if (typeof syncKeys !== 'undefined' && syncKeys.includes(k)) markPending();
        };
        localStorage.removeItem = function (k) {
            const prev = k === K.session ? load(K.session, null) : null;
            remI.apply(this, arguments);
            if (prev && Date.now() - loadedAt > 3000) logAct('session', 'چوونەدەرەوە', prev.role === 'owner' ? 'خاوەنکار' : 'کاشێر', prev.name);
        };
    })();

    /* ================================================================
       ١. جۆری پارەدان، حیسابی باقی و خاڵ
       ================================================================ */
    const pay = { type: 'cash', redeemPts: 0, redeemAmt: 0 };

    function salesTotal() { return unformat(($('grandTotalSales') || {}).textContent); }

    function setPayType(t) {
        pay.type = t;
        document.querySelectorAll('#payPanel .pay-type').forEach(b => b.classList.toggle('active', b.getAttribute('data-pay') === t));
        $('payCashBox').style.display = t === 'cash' ? '' : 'none';
        $('payQuick').style.display = t === 'cash' ? '' : 'none';
        $('payDueBox').style.display = t === 'debt' ? '' : 'none';
        $('payCustReq').textContent = t === 'debt' ? '(پێویستە)' : '(ئارەزوومەندانە، بۆ خاڵ)';
        $('payCustReq').classList.toggle('req', t === 'debt');
        $('payPanel').setAttribute('data-type', t);
        updateChange();
    }

    function updateChange() {
        const box = $('payChangeBox'); if (!box) return;
        const total = salesTotal(), rec = unformat($('payReceived').value);
        if (pay.type !== 'cash' || !rec) { box.innerHTML = ''; box.className = 'pay-change'; return; }
        const diff = rec - total;
        if (diff >= 0) { box.className = 'pay-change ok'; box.innerHTML = `باقی بۆ کڕیار: <b>${num(diff)}</b> دینار`; }
        else { box.className = 'pay-change bad'; box.innerHTML = `⚠️ کەمە: <b>${num(-diff)}</b> دینار`; }
    }
    function quickCash(v) {
        const total = salesTotal();
        $('payReceived').value = num(v === 'exact' ? total : v);
        updateChange();
    }

    function customers() { return load(K.cust, {}); }
    function resolveCustomer(raw) {
        const v = String(raw || '').trim(); if (!v) return '';
        const c = customers();
        if (c[v]) return v;
        const p = waPhone(v);
        if (p.length >= 10) { const hit = Object.keys(c).find(n => waPhone(c[n].phone) === p); if (hit) return hit; }
        const lv = v.toLowerCase();
        return Object.keys(c).find(n => n.toLowerCase() === lv) || v;
    }
    function custSearch(input) {
        const val = input.value.trim().toLowerCase(), list = $('payCustList');
        list.innerHTML = '';
        if (pay.redeemAmt) cancelRedeem(); else updatePoints();
        if (!val) { list.style.display = 'none'; return; }
        const c = customers(), debts = load(K.debts, {});
        const names = [...new Set(Object.keys(c).concat(Object.keys(debts)))].filter(n => n.toLowerCase().includes(val) || String((c[n] || {}).phone || '').includes(val)).slice(0, 20);
        if (!names.length) { list.style.display = 'none'; return; }
        names.forEach(n => {
            const div = document.createElement('div');
            const info = c[n] || {};
            div.innerHTML = `<span>${esc(n)}${info.phone ? ` <small style="color:#888; direction:ltr;">${esc(info.phone)}</small>` : ''}</span><span style="color:var(--warning);">${info.points ? '⭐ ' + num(info.points) : ''}</span>`;
            div.onmousedown = () => { input.value = n; list.style.display = 'none'; updatePoints(); };
            list.appendChild(div);
        });
        list.style.display = 'block';
    }
    function updatePoints() {
        const box = $('payPointsBox'); if (!box) return;
        const name = resolveCustomer($('payCustomer').value);
        const c = customers()[name];
        const s = settings();
        if (!c || !(c.points > 0) || !(s.pointValue > 0) || isReturnMode) { box.innerHTML = ''; return; }
        if (pay.redeemPts > 0) {
            box.innerHTML = `✅ ${num(pay.redeemPts)} خاڵ بەکارهات (−${num(pay.redeemAmt)} دینار) <button type="button" onclick="FX.cancelRedeem()">پاشگەزبوونەوە</button>`;
        } else {
            box.innerHTML = `⭐ <b>${esc(name)}</b> ${num(c.points)} خاڵی هەیە (بەهای ${num(c.points * s.pointValue)} دینار) <button type="button" onclick="FX.redeem()">بەکارهێنانی خاڵ</button>`;
        }
    }
    function redeem() {
        const name = resolveCustomer($('payCustomer').value), c = customers()[name], s = settings();
        if (!c || !(c.points > 0)) return;
        const room = salesTotal();
        const amt = Math.min(c.points * s.pointValue, room);
        if (amt <= 0) return toast('هیچ کاڵایەک لە وەسڵدا نییە!', 'error');
        const pts = Math.ceil(amt / s.pointValue);
        pay.redeemPts = pts; pay.redeemAmt = amt;
        $('discountValueSales').value = num(unformat($('discountValueSales').value) + amt);
        calculateAllSales();
    }
    function cancelRedeem() {
        if (!pay.redeemAmt) return;
        $('discountValueSales').value = num(Math.max(0, unformat($('discountValueSales').value) - pay.redeemAmt)) || '';
        pay.redeemPts = 0; pay.redeemAmt = 0;
        calculateAllSales();
    }
    function resetPay() {
        pay.redeemPts = 0; pay.redeemAmt = 0;
        ['payCustomer', 'payReceived', 'payDueDate'].forEach(id => { if ($(id)) $(id).value = ''; });
        setPayType('cash');
        updatePoints();
    }

    function addCustomerDebt(name, amount, note, due, kind) {
        const key = kind === 'company' ? K.cdebts : K.debts;
        const debts = load(key, {});
        if (!debts[name]) debts[name] = { totalIQD: 0, totalUSD: 0, history: [] };
        const d = debts[name];
        if (d.total !== undefined) { d.totalIQD = d.total; delete d.total; }
        d.totalIQD = Math.max(0, (d.totalIQD || 0) + amount);
        if (due) d.dueDate = due;
        d.history.unshift({ date: new Date().toLocaleDateString('en-GB') + ' ' + new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }), type: amount >= 0 ? 'add' : 'pay', amount: Math.abs(amount), currency: 'IQD', note: note, balance: d.totalIQD });
        save(key, debts);
        try { renderDebtorsList(); } catch (e) { }
    }

    function awardPoints(name, total, usedPts) {
        const c = customers(), s = settings();
        const x = c[name] || (c[name] = { phone: '', points: 0, spent: 0, visits: 0, created: Date.now() });
        const earned = Math.floor(Math.max(0, total) / 1000 * (s.pointsPer || 0));
        x.points = Math.max(0, (x.points || 0) - (usedPts || 0)) + earned;
        x.spent = (x.spent || 0) + total;
        x.visits = (x.visits || 0) + 1;
        x.lastVisit = Date.now();
        save(K.cust, c);
        return earned;
    }

    (function hookSale() {
        const prevCalc = window.calculateAllSales;
        window.calculateAllSales = function () { prevCalc.apply(this, arguments); try { updateChange(); updatePoints(); } catch (e) { } };

        const prevSale = window.processSale;
        window.processSale = function () {
            if (isSaleProcessed) return prevSale.apply(this, arguments);
            const total = salesTotal();
            const p = {
                type: pay.type, customer: resolveCustomer($('payCustomer').value),
                received: unformat($('payReceived').value), due: $('payDueDate').value,
                redeemPts: pay.redeemPts, redeemAmt: pay.redeemAmt
            };
            if (!isReturnMode && total > 0) {
                if (p.type === 'debt' && !p.customer) { toast('بۆ فرۆشتنی قەرز ناوی کڕیار بنووسە!', 'error'); $('payCustomer').focus(); return; }
                if (p.type === 'cash' && p.received > 0 && p.received < total && !confirm(`⚠️ پارەی وەرگیراو (${num(p.received)}) کەمترە لە کۆی وەسڵ (${num(total)}).\nهەر بەردەوام دەبیت؟`)) return;
            }
            p.change = p.type === 'cash' && p.received ? p.received - total : 0;
            const snap = Array.from(document.querySelectorAll('#itemsBodySales tr')).filter(r => unformat(r.querySelector('.price').value) > 0)
                .map(r => ({ code: findInvCode(r.querySelector('.item-code-input').value) || '', mult: parseFloat(r.getAttribute('data-multiplier')) || 1 }));
            const before = load(K.sales, []);
            const n0 = before.length, t0 = n0 ? before[0].timestamp : null;
            window._fxPendingPay = isReturnMode ? { type: 'cash' } : p;
            try { prevSale.apply(this, arguments); } finally { window._fxPendingPay = null; }
            const after = load(K.sales, []);
            if (!after.length || (after.length === n0 && after[0].timestamp === t0)) return;
            const rec = after[0];
            rec.items.forEach((it, i) => { if (snap[i]) { it.code = snap[i].code; it.mult = snap[i].mult; } });
            const s = session();
            if (s && !rec.cashier && s.role !== 'owner') { rec.cashier = s.name; rec.cashierId = s.id; }
            if (rec.isReturn) {
                rec.payment = { type: 'cash' };
            } else {
                rec.payment = { type: p.type, received: p.received || 0, change: p.change || 0, customer: p.customer || '' };
                if (p.customer) {
                    rec.payment.pointsEarned = awardPoints(p.customer, rec.totalNum, p.redeemPts);
                    if (p.redeemPts) rec.payment.pointsUsed = p.redeemPts;
                }
                if (p.type === 'debt') addCustomerDebt(p.customer, rec.totalNum, 'وەسڵی فرۆشتن #' + rcNo(rec), p.due);
            }
            save(K.sales, after);
            logAct('sale', rec.isReturn ? 'گەڕاندنەوە' : 'فرۆشتن', `وەسڵی #${rcNo(rec)} — ${num(Math.abs(rec.totalNum))} دینار — ${PAY_LABEL[rec.payment.type]}${rec.payment.customer ? ' — ' + rec.payment.customer : ''}`);
            resetPay();
            try { renderReceiptExtras(0); } catch (e) { }
        };

        const prevClear = window.clearSalesAfterPrint;
        window.clearSalesAfterPrint = function () { prevClear.apply(this, arguments); resetPay(); };
        const prevClearAll = window.clearAllSales;
        window.clearAllSales = function () { prevClearAll.apply(this, arguments); if (salesTotal() === 0) resetPay(); };
    })();

    /* ---------------- وەسڵ: ژمارە، پارەدان، واتسئاپ ---------------- */
    function renderReceiptExtras(index, pendingPay) {
        const history = load(K.sales, []), rec = history[index];
        const area = $('captureArea'); if (!rec || !area) return;
        let box = area.querySelector('.fx-rc-extra');
        if (!box) { box = document.createElement('div'); box.className = 'fx-rc-extra'; area.appendChild(box); }
        const p = rec.payment || pendingPay || null;
        const lines = [`<div><span>ژمارەی وەسڵ:</span><b>#${rcNo(rec)}</b></div>`];
        if (p) {
            lines.push(`<div><span>پارەدان:</span><b>${PAY_LABEL[p.type || 'cash']}</b></div>`);
            if (p.type === 'cash' && p.received) lines.push(`<div><span>وەرگیراو:</span><b>${num(p.received)}</b></div><div><span>باقی:</span><b>${num(Math.max(0, p.change))}</b></div>`);
            if (p.customer) lines.push(`<div><span>کڕیار:</span><b>${esc(p.customer)}</b></div>`);
            if (p.pointsEarned) lines.push(`<div><span>⭐ خاڵی ئەم کڕینە:</span><b>+${num(p.pointsEarned)}</b></div>`);
        }
        const cashier = rec.cashier || (pendingPay && session() && session().role !== 'owner' ? session().name : '');
        if (cashier) lines.push(`<div><span>کاشێر:</span><b>${esc(cashier)}</b></div>`);
        if (rec.linkedTo) lines.push(`<div><span>گەڕاندنەوە لە وەسڵی:</span><b>#${String(rec.linkedTo).slice(-6)}</b></div>`);
        box.innerHTML = lines.join('');
        const btns = $('modalBtns');
        if (btns && !btns.querySelector('.btn-wa')) {
            const b = document.createElement('button');
            b.className = 'btn btn-wa';
            b.innerHTML = '📲 واتسئاپ';
            b.onclick = () => sendReceiptWA(rec.timestamp);
            btns.insertBefore(b, btns.lastElementChild);
        }
    }
    (function hookReceiptModal() {
        const prev = window.openSalesReceiptModal;
        window.openSalesReceiptModal = function (index, autoPrint, isNewSale) {
            prev.apply(this, arguments);
            try { renderReceiptExtras(index, isNewSale ? window._fxPendingPay : null); } catch (e) { console.log(e); }
        };
    })();

    function receiptText(rec) {
        const lines = [`🧾 ${SHOP}`, `وەسڵی ژمارە #${rcNo(rec)}`, rec.date, '────────'];
        rec.items.forEach(it => lines.push(`${it.name} × ${it.qty} = ${num(Math.abs(it.total))}`));
        lines.push('────────');
        if (rec.discount > 0) lines.push(`داشکاندن: ${num(rec.discount)}`);
        lines.push(`کۆی گشتی: ${num(Math.abs(rec.totalNum))} دینار`);
        if (rec.payment) {
            lines.push(`پارەدان: ${PAY_LABEL[rec.payment.type || 'cash'].replace(/^\S+\s/, '')}`);
            if (rec.payment.pointsEarned) {
                const c = customers()[rec.payment.customer];
                lines.push(`⭐ خاڵی ئەم کڕینە: +${rec.payment.pointsEarned}${c ? ' (کۆی خاڵ: ' + c.points + ')' : ''}`);
            }
        }
        lines.push('', 'سوپاس بۆ کڕینەکەت 🌹');
        return lines.join('\n');
    }
    function sendReceiptWA(ts) {
        const rec = load(K.sales, []).find(r => r.timestamp === ts); if (!rec) return;
        const cname = rec.payment && rec.payment.customer;
        let phone = cname && customers()[cname] ? customers()[cname].phone : '';
        if (!phone) {
            phone = prompt('ژمارەی مۆبایلی کڕیار (بۆ نموونە 0750...):\n(بەتاڵی بهێڵە بۆ هەڵبژاردنی کۆنتاکت لە واتسئاپ)', '');
            if (phone === null) return;
            if (phone && cname) { const c = customers(); (c[cname] = c[cname] || { points: 0, spent: 0, visits: 0 }).phone = phone; save(K.cust, c); }
        }
        openWA(phone, receiptText(rec));
    }

    /* ================================================================
       ٢. ژماردنی قاسە لە کاتی داخستنی شیفت
       ================================================================ */
    function shiftMoney(userId, from, to) {
        const r = { cashIn: 0, cashOut: 0, card: 0, debt: 0, count: 0 };
        load(K.sales, []).forEach(rec => {
            if (rec.cashierId !== userId || rec.timestamp < from || rec.timestamp > (to || Infinity)) return;
            const t = payOf(rec);
            if (rec.isReturn) { if (t === 'cash') r.cashOut += Math.abs(rec.totalNum); return; }
            if (t === 'cash') { r.cashIn += rec.totalNum; r.count++; } else if (t === 'card') r.card += rec.totalNum; else r.debt += rec.totalNum;
        });
        return r;
    }

    function cashCountModal(s, done) {
        const shifts = load(K.shifts, []);
        const sh = shifts.find(x => x.id === s.shiftId);
        if (!sh) return done();
        const m = shiftMoney(s.id, sh.start);
        const float = settings().cashFloat || 0;
        const expected = float + m.cashIn - m.cashOut;
        const box = modal(
            `<h3 class="fx-m-title">🧮 ژماردنی قاسە</h3>
             <p class="fx-hint" style="text-align:center;">پێش داخستنی شیفت، پارەی ناو قاسە بژمێرە و بینووسە.</p>
             <div class="fx-kv">
               ${float ? `<div><span>پارەی سەرەتا</span><b>${num(float)}</b></div>` : ''}
               <div><span>💵 فرۆشتنی کاش (${m.count} وەسڵ)</span><b>${num(m.cashIn)}</b></div>
               ${m.cashOut ? `<div><span>🔄 گەڕاوەی کاش</span><b>−${num(m.cashOut)}</b></div>` : ''}
               ${m.card ? `<div><span>💳 کارت (لە قاسەدا نییە)</span><b>${num(m.card)}</b></div>` : ''}
               ${m.debt ? `<div><span>📒 قەرز (لە قاسەدا نییە)</span><b>${num(m.debt)}</b></div>` : ''}
               <div class="tot"><span>دەبێت لە قاسەدا بێت</span><b>${num(expected)} دینار</b></div>
             </div>
             <label class="fx-lbl">💰 پارەی ژمێردراو لە قاسە:</label>
             <input type="text" id="fxCounted" class="format-num" inputmode="decimal" placeholder="0" style="font-size:22px; font-weight:900;">
             <div id="fxCountDiff" class="pay-change"></div>
             <div class="top-btns" style="margin-top:14px;"><button class="btn btn-save" id="fxCountOk">تۆمارکردن و بەردەوامبوون</button><button class="btn btn-clear" id="fxCountNo">پاشگەزبوونەوە</button></div>`);
        const inp = box.querySelector('#fxCounted'), out = box.querySelector('#fxCountDiff');
        const upd = () => {
            if (inp.value.trim() === '') { out.className = 'pay-change'; out.innerHTML = ''; return; }
            const d = unformat(inp.value) - expected;
            if (d === 0) { out.className = 'pay-change ok'; out.innerHTML = '✅ قاسە تەواوە'; }
            else if (d > 0) { out.className = 'pay-change warn'; out.innerHTML = `⬆️ زیادە: <b>${num(d)}</b> دینار`; }
            else { out.className = 'pay-change bad'; out.innerHTML = `⬇️ کەمە: <b>${num(-d)}</b> دینار`; }
        };
        inp.addEventListener('input', () => setTimeout(upd, 0));
        setTimeout(() => inp.focus(), 80);
        box.querySelector('#fxCountNo').onclick = closeModal;
        box.querySelector('#fxCountOk').onclick = () => {
            if (inp.value.trim() === '') return toast('تکایە بڕی ژمێردراو بنووسە (ئەگەر بەتاڵە 0 بنووسە)!', 'error');
            const counted = unformat(inp.value), diff = counted - expected;
            if (diff !== 0 && !confirm(`${diff < 0 ? 'کەمی' : 'زیادەی'} ${num(Math.abs(diff))} دینار هەیە. دڵنیای ژمارەکە ڕاستە؟`)) return;
            const all = load(K.shifts, []);
            const x = all.find(v => v.id === sh.id);
            if (x) { x.cashCount = { ts: Date.now(), float: float, cashIn: m.cashIn, cashOut: m.cashOut, card: m.card, debt: m.debt, expected: expected, counted: counted, diff: diff }; save(K.shifts, all); }
            logAct('session', 'ژماردنی قاسە', `${s.name}: چاوەڕوان ${num(expected)} — ژمێردراو ${num(counted)} — ${diff === 0 ? 'تەواو' : (diff < 0 ? 'کەم ' : 'زیاد ') + num(Math.abs(diff))}`);
            closeModal();
            done();
        };
    }

    (function hookLock() {
        const prev = window.openLockModal;
        window.openLockModal = function () {
            const s = session();
            if (s && s.role === 'cashier') {
                // پرسیاری وەسڵی سەیڤنەکراو لە cashierClose ـی script.js دا دەکرێت
                cashCountModal(s, () => prev.apply(this, arguments));
                return;
            }
            prev.apply(this, arguments);
        };
    })();

    function renderCashCounts() {
        const tab = $('tab-cashiers'); if (!tab) return;
        let sec = $('fxCashCounts');
        if (!sec) {
            sec = document.createElement('div');
            sec.className = 'history-section';
            sec.innerHTML = '<h3>🧮 ژماردنی قاسە (کۆتایی شیفتەکان)</h3><div class="table-responsive"><table class="data-table"><thead><tr><th>ڕێکەوت</th><th>کاشێر</th><th>چاوەڕوان</th><th>ژمێردراو</th><th>جیاوازی</th><th>کارت / قەرز</th></tr></thead><tbody id="fxCashCountsBody"></tbody></table></div>';
            sec.id = 'fxCashCounts';
            tab.appendChild(sec);
        }
        const rows = load(K.shifts, []).filter(s => s.cashCount).sort((a, b) => b.cashCount.ts - a.cashCount.ts).slice(0, 60);
        $('fxCashCountsBody').innerHTML = rows.map(s => {
            const c = s.cashCount, col = c.diff === 0 ? 'var(--success)' : (c.diff < 0 ? 'var(--danger)' : 'var(--warning)');
            return `<tr><td style="direction:ltr; font-size:12px;">${fmtTs(c.ts)}</td><td><b>${esc(s.userName)}</b></td><td>${num(c.expected)}</td><td>${num(c.counted)}</td><td style="font-weight:900; color:${col};">${c.diff === 0 ? '✅ تەواو' : (c.diff < 0 ? '−' : '+') + num(Math.abs(c.diff))}</td><td style="font-size:12px;">${num(c.card)} / ${num(c.debt)}</td></tr>`;
        }).join('') || '<tr><td colspan="6" style="color:#999;">هێشتا هیچ ژماردنێک نییە</td></tr>';
    }

    // ڕاپۆرتی داخستنی بازاڕ: دابەشبوونی پارەدان
    (function hookCloseMarket() {
        const prev = window.closeMarketReport;
        window.closeMarketReport = function () {
            prev.apply(this, arguments);
            const area = $('captureAreaDaily'); if (!area) return;
            const r = { cash: 0, card: 0, debt: 0, ret: 0 };
            load(K.sales, []).forEach(rec => {
                if (!inToday(rec.timestamp)) return;
                if (rec.isReturn) { if (payOf(rec) === 'cash') r.ret += Math.abs(rec.totalNum); return; }
                r[payOf(rec)] += rec.totalNum;
            });
            const div = document.createElement('div');
            div.className = 'fx-rc-extra';
            div.innerHTML = `<div><span>💵 فرۆشتنی کاش:</span><b>${num(r.cash)}</b></div><div><span>💳 فرۆشتنی کارت:</span><b>${num(r.card)}</b></div><div><span>📒 فرۆشتنی قەرز:</span><b>${num(r.debt)}</b></div><div><span>🔄 گەڕاوەی کاش:</span><b>${num(r.ret)}</b></div>`;
            area.appendChild(div);
        };
    })();

    /* ================================================================
       ٧. وەسڵی کڕین لە کۆمپانیا
       ================================================================ */
    let purRows = [];
    function purSearch(input, ev) {
        if (ev && !ev.isTrusted) { const c = findInvCode(input.value); if (c) { purAdd(c); input.value = ''; return; } }
        invSuggest(input, 'purItemList', code => { purAdd(code); input.value = ''; input.focus(); });
    }
    function purAddTyped() {
        const input = $('purSearch'), v = input.value.trim(); if (!v) return;
        const c = findInvCode(v);
        if (c) purAdd(c);
        else {
            const nv = normCode(v);
            const isCode = /^[\w-]+$/.test(nv) && /\d/.test(nv);
            purRows.push({ code: isCode ? nv : '', name: isCode ? '' : v, qty: 1, buy: 0, sell: 0, exp: '', isNew: true });
            toast('کاڵایەکی نوێیە: ناو و نرخی فرۆشتنی بنووسە.');
        }
        input.value = '';
        $('purItemList').style.display = 'none';
        renderPur();
    }
    function purAdd(code) {
        const it = getInventory()[code]; if (!it) return;
        const row = purRows.find(r => r.code === code && !r.isNew);
        if (row) row.qty += 1;
        else purRows.push({ code: code, name: it.name, qty: 1, buy: it.buyPrice || 0, sell: 0, exp: '', isNew: false });
        renderPur();
    }
    function purSet(i, field, el) {
        const r = purRows[i]; if (!r) return;
        if (field === 'code') { r.code = normCode(el.value); return; }
        if (field === 'qty') r.qty = parseFloat(normCode(el.value)) || 0;
        else if (field === 'buy' || field === 'sell') r[field] = unformat(el.value);
        else r[field] = el.value;
        purCalc();
    }
    function purDel(i) { purRows.splice(i, 1); renderPur(); }
    function renderPur() {
        const body = $('purBody'); if (!body) return;
        const inv = getInventory();
        body.innerHTML = purRows.map((r, i) => {
            const it = inv[r.code];
            const nameCell = r.isNew
                ? `<input type="text" value="${esc(r.name)}" placeholder="ناوی کاڵای نوێ" onchange="FX.purSet(${i},'name',this)"><input type="text" value="${esc(r.code)}" placeholder="کۆد (ئارەزوومەندانە)" style="margin-top:4px; font-size:12px;" onchange="FX.purSet(${i},'code',this)">`
                : `<b>${esc(r.name)}</b><div class="fx-sub">ماوە: ${it && it.qty !== undefined ? it.qty : '-'} — فرۆشتن: ${num(it ? it.sellPrice : 0)}</div>`;
            return `<tr><td style="text-align:right;">${nameCell}</td>
                <td><input type="number" min="0" value="${r.qty}" oninput="FX.purSet(${i},'qty',this)"></td>
                <td><input type="text" class="format-num" inputmode="decimal" value="${r.buy ? num(r.buy) : ''}" oninput="FX.purSet(${i},'buy',this)"></td>
                <td><input type="text" class="format-num" inputmode="decimal" value="${r.sell ? num(r.sell) : ''}" placeholder="${r.isNew ? 'پێویستە' : 'وەک خۆی'}" oninput="FX.purSet(${i},'sell',this)"></td>
                <td><input type="date" value="${esc(r.exp)}" onchange="FX.purSet(${i},'exp',this)"></td>
                <td class="fx-rowtot" id="purRowTot${i}">${num(r.qty * r.buy)}</td>
                <td><button class="btn-delete-row" onclick="FX.purDel(${i})">🗑️</button></td></tr>`;
        }).join('') || '<tr><td colspan="7" style="color:#999;">هێشتا هیچ کاڵایەک زیاد نەکراوە</td></tr>';
        purCalc();
    }
    function purCalc() {
        let total = 0;
        purRows.forEach((r, i) => { const t = r.qty * r.buy; total += t; const el = $('purRowTot' + i); if (el) el.textContent = num(t); });
        const paid = unformat($('purPaid').value);
        $('purTotal').textContent = num(total);
        $('purRemain').textContent = num(Math.max(0, total - paid));
        return { total: total, paid: paid, remain: Math.max(0, total - paid) };
    }
    function savePurchase() {
        const company = $('purCompany').value.trim();
        if (!company) return toast('ناوی کۆمپانیا بنووسە!', 'error');
        if (!purRows.length) return toast('هیچ کاڵایەک لە وەسڵدا نییە!', 'error');
        for (const r of purRows) {
            if (!(r.qty > 0)) return toast('عەدەدی هەموو کاڵاکان بنووسە!', 'error');
            if (r.isNew && (!r.name.trim() || !(r.sell > 0))) return toast('بۆ کاڵای نوێ ناو و نرخی فرۆشتن پێویستە!', 'error');
        }
        const t = purCalc();
        if (!confirm(`تۆمارکردنی وەسڵی کڕین لە "${company}"؟\nکۆ: ${num(t.total)} — دراو: ${num(t.paid)} — قەرز: ${num(t.remain)} دینار`)) return;
        const inv = getInventory();
        const items = [];
        purRows.forEach(r => {
            let code = r.code;
            if (r.isNew) {
                code = normCode(code);
                const clash = code && (findInvKey(inv, code) || findPackKey(inv, code));
                if (clash) code = ''; // ئەم کۆدە پێشتر هەیە → کۆدی نوێ دروست دەکرێت بۆ ئەوەی کاڵای کۆن نەسڕێتەوە
                code = code || ('كۆد_' + Date.now().toString().slice(-6) + Math.floor(Math.random() * 90 + 10));
                inv[code] = { name: r.name.trim(), buyPrice: r.buy, sellPrice: r.sell, qty: r.qty, discount: 0, packCode: '', packRatio: 10, packSellPrice: 0 };
                logAct('stock', 'ناساندنی کاڵای نوێ', `${r.name} — لە وەسڵی کڕین`);
            } else {
                const it = inv[code];
                const nb = r.buy > 0 ? r.buy : it.buyPrice, ns = r.sell > 0 ? r.sell : it.sellPrice;
                recordPrice(code, it.name, it.buyPrice, it.sellPrice, nb, ns, 'وەسڵی کڕین — ' + company);
                it.buyPrice = nb; it.sellPrice = ns;
                it.qty = (it.qty || 0) + r.qty;
            }
            items.push({ code: code, name: inv[code].name, qty: r.qty, buy: r.buy, exp: r.exp });
        });
        saveInventory(inv);
        items.forEach(x => { if (x.exp) addExpiryRecord(x.code, x.name, x.qty, x.exp, 'وەسڵی کڕین — ' + company); });
        const date = $('purDate').value || todayStr();
        const rec = { id: uid(), ts: Date.now(), date: date, company: company, items: items, total: t.total, paid: t.paid, remain: t.remain, note: $('purNote').value.trim(), by: who() };
        const list = load(K.pur, []); list.unshift(rec); if (list.length > 500) list.length = 500; save(K.pur, list);
        if (t.remain > 0) addCustomerDebt(company, t.remain, 'وەسڵی کڕین ' + date + (rec.note ? ' — ' + rec.note : ''), '', 'company');
        logAct('stock', 'وەسڵی کڕین', `${company} — ${items.length} کاڵا — کۆ ${num(t.total)} — قەرز ${num(t.remain)}`);
        purRows = [];
        ['purCompany', 'purPaid', 'purNote'].forEach(id => { $(id).value = ''; });
        renderPur(); renderPurHist();
        toast('وەسڵی کڕین تۆمارکرا: مەخزەن، ئێکسپایەر و قەرز نوێکرانەوە.');
    }
    function renderPurHist() {
        const body = $('purHistBody'); if (!body) return;
        const companies = Object.keys(load(K.cdebts, {})).concat(load(K.pur, []).map(p => p.company));
        $('purCompanyList').innerHTML = [...new Set(companies)].map(c => `<option value="${esc(c)}">`).join('');
        body.innerHTML = load(K.pur, []).slice(0, 100).map(p => `<tr><td style="direction:ltr;">${esc(p.date)}</td><td><b>${esc(p.company)}</b></td><td>${num(p.total)}</td><td>${num(p.paid)}</td><td style="color:${p.remain ? 'var(--danger)' : 'var(--success)'}; font-weight:800;">${num(p.remain)}</td><td><button class="btn-delete-row" style="background-image:var(--grad-accent);" onclick="FX.viewPurchase('${esc(p.id)}')">👁</button></td></tr>`).join('') ||
            '<tr><td colspan="6" style="color:#999;">هیچ وەسڵێکی کڕین نییە</td></tr>';
    }
    function viewPurchase(id) {
        const p = load(K.pur, []).find(x => x.id === id); if (!p) return;
        modal(`<h3 class="fx-m-title">🚚 ${esc(p.company)} — ${esc(p.date)}</h3>
            <div class="table-responsive"><table class="data-table"><thead><tr><th>کاڵا</th><th>عەدەد</th><th>نرخ</th><th>ئێکسپایەر</th><th>کۆ</th></tr></thead><tbody>
            ${p.items.map(i => `<tr><td>${esc(i.name)}</td><td>${i.qty}</td><td>${num(i.buy)}</td><td style="direction:ltr;">${esc(i.exp || '-')}</td><td>${num(i.qty * i.buy)}</td></tr>`).join('')}
            </tbody></table></div>
            <div class="fx-kv" style="margin-top:12px;"><div><span>کۆ</span><b>${num(p.total)}</b></div><div><span>دراو</span><b>${num(p.paid)}</b></div><div class="tot"><span>قەرز</span><b>${num(p.remain)}</b></div></div>
            ${p.note ? `<p class="fx-hint">تێبینی: ${esc(p.note)}</p>` : ''}<p class="fx-hint">تۆمارکراو لەلایەن: ${esc(p.by)}</p>
            <button class="btn btn-clear" style="width:100%; margin-top:10px;" onclick="FX.closeModal()">داخستن</button>`, true);
    }

    /* ================================================================
       ٨ (جەرد). جەردکردنی مەخزەن
       ================================================================ */
    let stRows = load('fxStocktakeDraft', []);
    const stSave = () => localStorage.setItem('fxStocktakeDraft', JSON.stringify(stRows));
    // سکانی دەستە (کارتۆن) هەموو پاکەتەکانی ناوی دەژمێرێت
    function stStep(raw) {
        const inv = getInventory();
        if (findInvKey(inv, raw)) return 1;
        const pk = findPackKey(inv, raw);
        return pk ? (inv[pk].packRatio || 10) : 1;
    }
    function stSearch(input, ev) {
        if (ev && !ev.isTrusted) { const c = findInvCode(input.value); if (c) { stAdd(c, stStep(input.value)); input.value = ''; return; } }
        invSuggest(input, 'stItemList', code => { stAdd(code, 0); input.value = ''; });
    }
    function stAddTyped() {
        const input = $('stSearch'), c = findInvCode(input.value);
        if (!c) return toast('ئەم کاڵایە لە کۆگادا نییە: ' + normCode(input.value), 'error');
        stAdd(c, stStep(input.value)); input.value = ''; $('stItemList').style.display = 'none';
    }
    function stAdd(code, increment) {
        let r = stRows.find(x => x.code === code);
        if (!r) { r = { code: code, counted: increment ? increment : '' }; stRows.unshift(r); }
        else if (increment) r.counted = (parseFloat(r.counted) || 0) + increment;
        stSave(); renderSt();
        setTimeout(() => { const el = document.querySelector(`#stBody input[data-code="${CSS.escape(code)}"]`); if (el && !increment) el.focus(); }, 30);
    }
    function stAddAll() {
        Object.keys(getInventory()).forEach(c => { if (!stRows.some(r => r.code === c)) stRows.push({ code: c, counted: '' }); });
        stSave(); renderSt();
    }
    function stSet(code, el) { const r = stRows.find(x => x.code === code); if (r) { r.counted = el.value === '' ? '' : parseFloat(el.value); stSave(); renderStSummary(); const tr = el.closest('tr'); if (tr) fillStRow(tr, r); } }
    function stDel(code) { stRows = stRows.filter(r => r.code !== code); stSave(); renderSt(); }
    function stClear() { if (stRows.length && !confirm('لیستی ژماردن پاک بکرێتەوە؟')) return; stRows = []; stSave(); renderSt(); }
    function fillStRow(tr, r) {
        const it = getInventory()[r.code] || {};
        const sys = it.qty || 0;
        const dCell = tr.querySelector('.st-diff'), vCell = tr.querySelector('.st-val');
        if (r.counted === '' || r.counted == null || isNaN(r.counted)) { dCell.textContent = '—'; vCell.textContent = '—'; dCell.style.color = ''; tr.classList.remove('st-short', 'st-over'); return; }
        const d = r.counted - sys, v = d * (it.buyPrice || 0);
        dCell.textContent = d === 0 ? '✅ 0' : (d > 0 ? '+' : '') + d;
        dCell.style.color = d === 0 ? 'var(--success)' : (d < 0 ? 'var(--danger)' : 'var(--warning)');
        vCell.textContent = d === 0 ? '0' : (d > 0 ? '+' : '−') + num(Math.abs(v));
        tr.classList.toggle('st-short', d < 0); tr.classList.toggle('st-over', d > 0);
    }
    function renderSt() {
        const body = $('stBody'); if (!body) return;
        const inv = getInventory();
        stRows = stRows.filter(r => inv[r.code]);
        body.innerHTML = stRows.map(r => {
            const it = inv[r.code];
            return `<tr><td style="text-align:right;"><b>${esc(it.name)}</b><div class="fx-sub" style="direction:ltr; text-align:right;">${esc(r.code)}</div></td><td>${it.qty !== undefined ? it.qty : 0}</td>
                <td><input type="number" min="0" data-code="${esc(r.code)}" value="${r.counted === '' ? '' : r.counted}" oninput="FX.stSet(${jsArg(r.code)}, this)" placeholder="بژمێرە"></td>
                <td class="st-diff">—</td><td class="st-val">—</td><td><button class="btn-delete-row" onclick="FX.stDel(${jsArg(r.code)})">🗑️</button></td></tr>`;
        }).join('') || '<tr><td colspan="6" style="color:#999;">کاڵا سکان بکە بۆ دەستپێکردن</td></tr>';
        Array.from(body.querySelectorAll('tr')).forEach((tr, i) => { if (stRows[i]) fillStRow(tr, stRows[i]); });
        renderStSummary();
    }
    function stCalc() {
        const inv = getInventory(); let counted = 0, shortQ = 0, overQ = 0, val = 0;
        const items = [];
        stRows.forEach(r => {
            if (r.counted === '' || r.counted == null || isNaN(r.counted)) return;
            const it = inv[r.code]; const sys = it.qty || 0, d = r.counted - sys;
            counted++; if (d < 0) shortQ += -d; if (d > 0) overQ += d; val += d * (it.buyPrice || 0);
            items.push({ code: r.code, name: it.name, system: sys, counted: r.counted, diff: d, value: d * (it.buyPrice || 0) });
        });
        return { counted: counted, shortQ: shortQ, overQ: overQ, val: val, items: items };
    }
    function renderStSummary() {
        const c = stCalc(), box = $('stSummary'); if (!box) return;
        box.innerHTML = `<span class="exp-chip">📋 ژمێردراو: <b>${c.counted}</b> / ${stRows.length}</span><span class="exp-chip red">⬇️ کەم: <b>${c.shortQ}</b></span><span class="exp-chip amber">⬆️ زیاد: <b>${c.overQ}</b></span><span class="exp-chip ${c.val < 0 ? 'red' : ''}">💰 بەهای جیاوازی: <b>${c.val < 0 ? '−' : ''}${num(Math.abs(c.val))}</b> دینار</span>`;
    }
    function stApply() {
        const c = stCalc();
        if (!c.counted) return toast('هیچ کاڵایەک نەژمێردراوە!', 'error');
        if (!confirm(`${c.counted} کاڵا نوێ دەکرێنەوە بەپێی ژماردنەکە.\nکەم: ${c.shortQ} — زیاد: ${c.overQ} — بەها: ${num(c.val)} دینار\nدڵنیای؟`)) return;
        const inv = getInventory();
        c.items.forEach(x => { inv[x.code].qty = x.counted; });
        saveInventory(inv);
        const list = load(K.st, []); list.unshift({ id: uid(), ts: Date.now(), by: who(), items: c.items, shortQ: c.shortQ, overQ: c.overQ, value: c.val }); if (list.length > 50) list.length = 50; save(K.st, list);
        logAct('stock', 'جەردکردنی مەخزەن', `${c.counted} کاڵا — کەم ${c.shortQ} — زیاد ${c.overQ} — بەها ${num(c.val)}`);
        stRows = stRows.filter(r => r.counted === '' || r.counted == null); stSave();
        renderSt(); renderStHist();
        toast('مەخزەن بەپێی جەردەکە نوێکرایەوە.');
    }
    function renderStHist() {
        const body = $('stHistBody'); if (!body) return;
        body.innerHTML = load(K.st, []).map(s => `<tr><td style="direction:ltr; font-size:12px;">${fmtTs(s.ts)}</td><td>${s.items.length}</td><td style="color:var(--danger); font-weight:800;">${s.shortQ}</td><td style="color:var(--warning); font-weight:800;">${s.overQ}</td><td style="font-weight:800; color:${s.value < 0 ? 'var(--danger)' : 'var(--success)'};">${s.value < 0 ? '−' : ''}${num(Math.abs(s.value))}</td><td><button class="btn-delete-row" style="background-image:var(--grad-accent);" onclick="FX.viewSt('${esc(s.id)}')">👁</button></td></tr>`).join('') ||
            '<tr><td colspan="6" style="color:#999;">هێشتا هیچ جەردێک نەکراوە</td></tr>';
    }
    function viewSt(id) {
        const s = load(K.st, []).find(x => x.id === id); if (!s) return;
        const diffs = s.items.filter(i => i.diff !== 0);
        modal(`<h3 class="fx-m-title">✅ جەرد — ${fmtTs(s.ts)}</h3><p class="fx-hint" style="text-align:center;">${esc(s.by)} — ${s.items.length} کاڵا ژمێردرا، ${diffs.length} جیاوازی</p>
            <div class="table-responsive"><table class="data-table"><thead><tr><th>کاڵا</th><th>سیستەم</th><th>ژمێردراو</th><th>جیاوازی</th><th>بەها</th></tr></thead><tbody>
            ${(diffs.length ? diffs : s.items).map(i => `<tr><td>${esc(i.name)}</td><td>${i.system}</td><td>${i.counted}</td><td style="font-weight:800; color:${i.diff < 0 ? 'var(--danger)' : (i.diff > 0 ? 'var(--warning)' : 'var(--success)')};">${i.diff > 0 ? '+' : ''}${i.diff}</td><td>${num(i.value)}</td></tr>`).join('')}
            </tbody></table></div><button class="btn btn-clear" style="width:100%; margin-top:12px;" onclick="FX.closeModal()">داخستن</button>`, true);
    }

    /* ================================================================
       ١٠. گۆڕینی نرخی کۆمەڵ
       ================================================================ */
    const bulkOff = new Set();
    function bulkCalc(p) {
        const mode = $('bulkMode').value, v = parseFloat($('bulkValue').value) || 0, r = parseInt($('bulkRound').value, 10) || 0;
        if (!v || !p) return p;
        return Math.max(0, roundTo(mode === 'pct' ? p * (1 + v / 100) : p + v, r));
    }
    function bulkMatches() {
        const q = $('bulkFilter').value.trim().toLowerCase(), inv = getInventory();
        return Object.keys(inv).filter(c => !q || c.toLowerCase().includes(q) || (inv[c].name || '').toLowerCase().includes(q));
    }
    function bulkPreview() {
        const body = $('bulkBody'); if (!body) return;
        const inv = getInventory(), tgt = $('bulkTarget').value;
        const codes = bulkMatches().slice(0, 500);
        body.innerHTML = codes.map(c => {
            const it = inv[c];
            const cur = tgt === 'buy' ? `کڕین ${num(it.buyPrice)}` : (tgt === 'both' ? `${num(it.buyPrice)} / ${num(it.sellPrice)}` : num(it.sellPrice));
            const nw = tgt === 'buy' ? `کڕین ${num(bulkCalc(it.buyPrice))}` : (tgt === 'both' ? `${num(bulkCalc(it.buyPrice))} / ${num(bulkCalc(it.sellPrice))}` : num(bulkCalc(it.sellPrice)));
            const changed = nw !== cur;
            return `<tr><td><input type="checkbox" ${bulkOff.has(c) ? '' : 'checked'} onchange="FX.bulkPick(${jsArg(c)}, this.checked)"></td><td style="text-align:right;"><b>${esc(it.name)}</b>${it.usdSell ? ' <small class="fx-usd">$</small>' : ''}</td><td>${cur}</td><td style="font-weight:900; color:${changed ? 'var(--c)' : 'inherit'};">${nw}</td></tr>`;
        }).join('') || '<tr><td colspan="4" style="color:#999;">هیچ کاڵایەک نەدۆزرایەوە</td></tr>';
    }
    function bulkPick(c, on) { if (on) bulkOff.delete(c); else bulkOff.add(c); }
    function bulkToggleAll(on) { bulkMatches().forEach(c => { if (on) bulkOff.delete(c); else bulkOff.add(c); }); bulkPreview(); }
    function bulkApply() {
        const v = parseFloat($('bulkValue').value) || 0;
        if (!v) return toast('بڕی گۆڕین بنووسە!', 'error');
        const codes = bulkMatches().filter(c => !bulkOff.has(c));
        if (!codes.length) return toast('هیچ کاڵایەک هەڵنەبژێردراوە!', 'error');
        const tgt = $('bulkTarget').value, desc = $('bulkMode').value === 'pct' ? v + '%' : num(v) + ' دینار';
        if (!confirm(`نرخی ${codes.length} کاڵا بە ${desc} دەگۆڕێت. دڵنیای؟`)) return;
        const inv = getInventory();
        let n = 0;
        codes.forEach(c => {
            const it = inv[c], ob = it.buyPrice, os = it.sellPrice;
            if (tgt !== 'sell') it.buyPrice = bulkCalc(it.buyPrice);
            if (tgt !== 'buy') it.sellPrice = bulkCalc(it.sellPrice);
            if (ob !== it.buyPrice || os !== it.sellPrice) { n++; recordPrice(c, it.name, ob, os, it.buyPrice, it.sellPrice, 'گۆڕینی کۆمەڵ ' + desc); }
        });
        saveInventory(inv);
        logAct('price', 'گۆڕینی نرخی کۆمەڵ', `${n} کاڵا — ${desc}${$('bulkFilter').value ? ' — «' + $('bulkFilter').value + '»' : ''}`);
        $('bulkValue').value = '';
        bulkPreview();
        toast(`نرخی ${n} کاڵا گۆڕدرا.`);
    }

    /* ================================================================
       ١١. نرخی دۆلار
       ================================================================ */
    function renderUsd() {
        const body = $('usdBody'); if (!body) return;
        const s = settings();
        if (!$('usdRate').value) $('usdRate').value = num(usdRate());
        $('usdRound').value = String(s.usdRound);
        const inv = getInventory();
        const codes = Object.keys(inv).filter(c => inv[c].usdSell > 0 || inv[c].usdBuy > 0);
        body.innerHTML = codes.map(c => {
            const it = inv[c];
            return `<tr><td style="text-align:right;"><b>${esc(it.name)}</b></td>
                <td><input type="text" inputmode="decimal" value="${it.usdBuy || ''}" onchange="FX.usdSet(${jsArg(c)},'usdBuy',this)" style="min-height:38px;"></td>
                <td><input type="text" inputmode="decimal" value="${it.usdSell || ''}" onchange="FX.usdSet(${jsArg(c)},'usdSell',this)" style="min-height:38px;"></td>
                <td style="font-weight:900;">${num(it.sellPrice)}</td>
                <td><button class="btn-delete-row" onclick="FX.usdRemove(${jsArg(c)})">🗑️</button></td></tr>`;
        }).join('') || '<tr><td colspan="5" style="color:#999;">هیچ کاڵایەکی دۆلاری نییە</td></tr>';
    }
    function usdRecalc(inv, rate, rnd, source) {
        let n = 0;
        Object.keys(inv).forEach(c => {
            const it = inv[c];
            if (!(it.usdSell > 0) && !(it.usdBuy > 0)) return;
            const ob = it.buyPrice, os = it.sellPrice;
            if (it.usdSell > 0) it.sellPrice = roundTo(it.usdSell * rate / 100, rnd);
            if (it.usdBuy > 0) it.buyPrice = Math.round(it.usdBuy * rate / 100);
            if (ob !== it.buyPrice || os !== it.sellPrice) { n++; recordPrice(c, it.name, ob, os, it.buyPrice, it.sellPrice, source); }
        });
        return n;
    }
    function usdApplyRate() {
        const rate = unformat($('usdRate').value), rnd = parseInt($('usdRound').value, 10) || 0;
        if (!(rate > 0)) return toast('نرخی دۆلار بنووسە!', 'error');
        saveSetting({ usdRate: rate, usdRound: rnd });
        if ($('dollarRateSales')) { $('dollarRateSales').value = num(rate); calculateAllSales(); }
        const inv = getInventory();
        const n = usdRecalc(inv, rate, rnd, 'نرخی دۆلار ' + num(rate));
        saveInventory(inv);
        logAct('price', 'گۆڕینی نرخی دۆلار', `١٠٠$ = ${num(rate)} — ${n} کاڵا نوێکرانەوە`);
        renderUsd();
        toast(`نرخی دۆلار پاشەکەوت کرا. ${n} کاڵا نوێکرانەوە.`);
    }
    function usdSet(code, field, el) {
        const inv = getInventory(), it = inv[code]; if (!it) return;
        const v = parseUsd(el.value);
        if (v > 0) it[field] = v; else delete it[field];
        const s = settings();
        usdRecalc({ [code]: it }, usdRate(), s.usdRound, 'نرخی دۆلار');
        saveInventory(inv); renderUsd();
    }
    function usdRemove(code) {
        const inv = getInventory(), it = inv[code]; if (!it) return;
        if (!confirm(`"${it.name}" لە لیستی دۆلاری لادەبرێت (نرخی دینار وەک خۆی دەمێنێت).`)) return;
        delete it.usdBuy; delete it.usdSell; saveInventory(inv); renderUsd();
    }

    /* ================================================================
       ١٢. لیستی داواکاری بۆ کۆمپانیا
       ================================================================ */
    const orderEdit = {}, orderOff = new Set();
    function orderItems() {
        const inv = getInventory();
        return Object.keys(inv).filter(c => inv[c].qty !== undefined && inv[c].qty <= itemLowLimit(inv[c]))
            .sort((a, b) => inv[a].qty - inv[b].qty)
            .map(c => ({ code: c, name: inv[c].name, qty: inv[c].qty, want: orderEdit[c] != null ? orderEdit[c] : Math.max(1, itemLowLimit(inv[c]) * 2 - inv[c].qty) }));
    }
    function renderOrderList() {
        const body = $('orderListBody'); if (!body) return;
        if (!$('orderPhone').value) $('orderPhone').value = settings().orderPhone || '';
        body.innerHTML = orderItems().map(o => `<tr><td><input type="checkbox" ${orderOff.has(o.code) ? '' : 'checked'} onchange="FX.orderPick(${jsArg(o.code)}, this.checked)"></td><td style="text-align:right;"><b>${esc(o.name)}</b></td><td style="color:var(--danger); font-weight:900;">${o.qty}</td><td><input type="number" min="0" value="${o.want}" oninput="FX.orderSet(${jsArg(o.code)}, this.value)" style="min-height:38px;"></td></tr>`).join('') ||
            '<tr><td colspan="4" style="color:var(--success);">✅ هیچ کاڵایەک کەم نییە</td></tr>';
    }
    function orderText() {
        const items = orderItems().filter(o => !orderOff.has(o.code) && o.want > 0);
        if (!items.length) return '';
        return [`📝 داواکاری — ${SHOP}`, new Date().toLocaleDateString('en-GB'), '', ...items.map((o, i) => `${i + 1}. ${o.name}: ${o.want}`), '', 'سوپاس 🌹'].join('\n');
    }
    function sendOrderList() {
        const t = orderText(); if (!t) return toast('هیچ کاڵایەک لە لیستدا نییە!', 'error');
        const phone = $('orderPhone').value.trim();
        if (phone !== settings().orderPhone) saveSetting({ orderPhone: phone });
        logAct('stock', 'ناردنی لیستی داواکاری', `${orderItems().filter(o => !orderOff.has(o.code)).length} کاڵا`);
        openWA(phone, t);
    }
    function copyOrderList() {
        const t = orderText(); if (!t) return toast('هیچ کاڵایەک لە لیستدا نییە!', 'error');
        const ok = () => toast('لیستەکە کۆپی کرا.');
        if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(t).then(ok, () => fallbackCopy(t, ok));
        else fallbackCopy(t, ok);
    }
    function fallbackCopy(t, ok) { const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); ok(); } catch (e) { } ta.remove(); }

    /* ================================================================
       ١٣ + ١٤ + ١٥. کڕیار، خاڵ، بیرهێنانەوەی قەرز
       ================================================================ */
    function saveCustomer() {
        const name = $('cuName').value.trim(), phone = $('cuPhone').value.trim();
        if (!name) return toast('ناوی کڕیار بنووسە!', 'error');
        const c = customers();
        const isNew = !c[name];
        c[name] = Object.assign({ points: 0, spent: 0, visits: 0, created: Date.now() }, c[name] || {}, { phone: phone });
        save(K.cust, c);
        logAct('money', isNew ? 'کڕیاری نوێ' : 'نوێکردنەوەی کڕیار', `${name}${phone ? ' — ' + phone : ''}`);
        $('cuName').value = ''; $('cuPhone').value = '';
        renderCustomers(); toast('کڕیار پاشەکەوت کرا.');
    }
    function editCustomer(name) { const c = customers()[name]; $('cuName').value = name; $('cuPhone').value = c ? c.phone || '' : ''; $('cuName').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    function deleteCustomer(name) {
        if (!confirm(`کڕیاری "${name}" و خاڵەکانی بسڕدرێتەوە؟`)) return;
        const c = customers(); delete c[name]; save(K.cust, c);
        logAct('delete', 'سڕینەوەی کڕیار', name); renderCustomers();
    }
    function adjustPoints(name) {
        const c = customers(), x = c[name]; if (!x) return;
        const v = prompt(`خاڵی "${name}" (ئێستا ${x.points || 0}):`, x.points || 0);
        if (v === null) return;
        const n = Math.max(0, parseInt(v, 10) || 0);
        logAct('money', 'گۆڕینی خاڵ', `${name}: ${x.points || 0} بۆ ${n}`);
        x.points = n; save(K.cust, c); renderCustomers();
    }
    function renderCustomers() {
        const body = $('cuBody'); if (!body) return;
        const s = settings();
        $('cuRules').innerHTML = `⭐ یاسای خاڵ: هەر 1,000 دینار = <b>${s.pointsPer}</b> خاڵ — هەر خاڵێک = <b>${num(s.pointValue)}</b> دینار داشکاندن. (لە «ڕێکخستن» دەگۆڕدرێت)`;
        const q = $('cuSearch').value.trim().toLowerCase(), c = customers();
        const names = Object.keys(c).filter(n => !q || n.toLowerCase().includes(q) || String(c[n].phone || '').includes(q)).sort((a, b) => (c[b].spent || 0) - (c[a].spent || 0));
        body.innerHTML = names.map(n => {
            const x = c[n];
            return `<tr><td style="text-align:right;"><b>${esc(n)}</b></td><td style="direction:ltr;">${esc(x.phone || '-')}</td><td style="color:var(--warning); font-weight:900;">⭐ ${num(x.points)}</td><td>${num(x.spent)}</td><td>${x.visits || 0}</td>
                <td style="white-space:nowrap;">${x.phone ? `<button class="btn-delete-row btn-wa-sm" onclick="FX.custWA(${jsArg(n)})">📲</button>` : ''}<button class="btn-delete-row" style="background-image:var(--grad-warning);" onclick="FX.adjustPoints(${jsArg(n)})">⭐</button><button class="btn-delete-row" style="background-image:var(--grad-accent);" onclick="FX.editCustomer(${jsArg(n)})">✏️</button><button class="btn-delete-row" onclick="FX.deleteCustomer(${jsArg(n)})">🗑️</button></td></tr>`;
        }).join('') || '<tr><td colspan="6" style="color:#999;">هێشتا هیچ کڕیارێک نییە. لە کاتی فرۆشتن ناوی کڕیار بنووسە بۆ دروستبوونی خۆکار.</td></tr>';
        renderOverdue();
    }
    function custWA(name) {
        const x = customers()[name]; if (!x) return;
        openWA(x.phone, `سڵاو ${name} 🌹\nلە ${SHOP}\nخاڵەکانت: ⭐ ${num(x.points)} (بەهای ${num(x.points * settings().pointValue)} دینار)\nسوپاس بۆ متمانەکەت!`);
    }
    function debtText(name, d) {
        const iqd = d.totalIQD !== undefined ? d.totalIQD : (d.total || 0), usd = d.totalUSD || 0;
        const parts = [];
        if (iqd > 0) parts.push(num(iqd) + ' دینار');
        if (usd > 0) parts.push(num(usd) + ' دۆلار');
        return [`سڵاو ${name} 🌹`, `بیرهێنانەوەیەکی دۆستانە لە ${SHOP}:`, `قەرزی ماوە: ${parts.join(' + ') || '0'}`, d.dueDate ? `کاتی دانەوە: ${d.dueDate}` : '', '', 'سوپاس بۆ هاوکاریت 🙏'].filter(x => x !== '').join('\n');
    }
    function debtRemind(name, phoneInputId) {
        const d = load(K.debts, {})[name]; if (!d) return;
        let phone = phoneInputId && $(phoneInputId) ? $(phoneInputId).value.trim() : ((customers()[name] || {}).phone || '');
        if (phone) { const c = customers(); c[name] = Object.assign({ points: 0, spent: 0, visits: 0 }, c[name] || {}, { phone: phone }); save(K.cust, c); }
        logAct('money', 'بیرهێنانەوەی قەرز', name);
        openWA(phone, debtText(name, d));
    }
    function renderOverdue() {
        const box = $('overdueList'); if (!box) return;
        const debts = load(K.debts, {}), today = todayStr(), c = customers();
        const names = Object.keys(debts).filter(n => { const d = debts[n]; const amt = (d.totalIQD || d.total || 0) + (d.totalUSD || 0); return amt > 0 && d.dueDate && d.dueDate <= today; })
            .sort((a, b) => debts[a].dueDate < debts[b].dueDate ? -1 : 1);
        box.innerHTML = names.map(n => {
            const d = debts[n], id = 'odp_' + Math.abs(n.split('').reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) | 0, 7));
            return `<div class="debtor-card debt-overdue" style="cursor:default; flex-wrap:wrap; gap:8px;"><div><div class="debtor-name">👤 ${esc(n)}</div><div style="font-size:12px; color:var(--danger); font-weight:bold;">📅 ${esc(d.dueDate)} — ${num(d.totalIQD || d.total || 0)} دینار${d.totalUSD ? ' + ' + num(d.totalUSD) + '$' : ''}</div></div>
                <div style="display:flex; gap:6px; align-items:center;"><input type="text" id="${id}" inputmode="tel" dir="ltr" placeholder="07xx..." value="${esc((c[n] || {}).phone || '')}" style="width:140px; min-height:38px;"><button class="btn-delete-row btn-wa-sm" onclick="FX.debtRemind(${jsArg(n)}, '${id}')">📲 بیرهێنانەوە</button></div></div>`;
        }).join('') || '<p class="fx-hint" style="text-align:center;">✅ هیچ قەرزێکی دواکەوتوو نییە</p>';
    }
    (function hookDebtModal() {
        const prev = window.openDebtModal;
        window.openDebtModal = function (name) {
            prev.apply(this, arguments);
            if (currentDebtMode !== 'customer') return;
            const holder = document.querySelector('#modalBody > div[data-html2canvas-ignore]'); if (!holder) return;
            const div = document.createElement('div');
            div.className = 'fx-wa-row';
            div.innerHTML = `<input type="text" id="fxDebtPhone" inputmode="tel" dir="ltr" placeholder="ژمارەی مۆبایل 07xx..." value="${esc((customers()[name] || {}).phone || '')}"><button class="btn btn-wa" onclick="FX.debtRemind(${jsArg(name)}, 'fxDebtPhone')">📲 ناردنی بیرهێنانەوە</button>`;
            holder.appendChild(div);
        };
    })();

    /* ================================================================
       ١٦ + ١٧. گەڕان لە وەسڵەکان و گەڕاندنەوە لەسەر وەسڵ
       ================================================================ */
    function renderReceipts() {
        const body = $('rcBody'); if (!body) return;
        if (!$('rcFrom').value) { const d = new Date(); d.setDate(d.getDate() - 6); $('rcFrom').value = dateStr(d); }
        if (!$('rcTo').value) $('rcTo').value = todayStr();
        const from = dayStart($('rcFrom').value), to = dayStart($('rcTo').value) + 86400000;
        const type = $('rcType').value, pt = $('rcPay').value, q = $('rcSearch').value.trim().toLowerCase().replace('#', '');
        const all = load(K.sales, []);
        let sum = 0, ret = 0, n = 0;
        const rows = [];
        all.forEach((r, i) => {
            const qHit = q && (rcNo(r).includes(q) || String(r.cashier || '').toLowerCase().includes(q) || String((r.payment || {}).customer || '').toLowerCase().includes(q) || r.items.some(it => String(it.name).toLowerCase().includes(q)) || String(r.note || '').toLowerCase().includes(q));
            if (q && !qHit) return;
            if (!(q && /^\d{4,6}$/.test(q)) && (r.timestamp < from || r.timestamp >= to)) return;
            if (type === 'sale' && r.isReturn) return;
            if (type === 'return' && !r.isReturn) return;
            if (pt !== 'all' && payOf(r) !== pt) return;
            n++; if (r.isReturn) ret += Math.abs(r.totalNum); else sum += r.totalNum;
            if (rows.length < 300) rows.push({ r: r, i: i });
        });
        $('rcSummary').innerHTML = `<span class="exp-chip">🧾 <b>${n}</b> وەسڵ</span><span class="exp-chip" style="color:var(--success);">🛒 فرۆشتن: <b>${num(sum)}</b></span><span class="exp-chip red">🔄 گەڕاوە: <b>${num(ret)}</b></span>`;
        body.innerHTML = rows.map(({ r, i }) => {
            const returned = r.returned ? Object.values(r.returned).reduce((a, b) => a + b, 0) : 0;
            const canReturn = !r.isReturn && r.items.some((it, k) => it.qty - ((r.returned || {})[k] || 0) > 0);
            return `<tr class="${r.isReturn ? 'rc-ret' : ''}"><td><b>#${rcNo(r)}</b>${r.isReturn ? '<div class="fx-sub" style="color:var(--danger);">گەڕاوە</div>' : (returned ? '<div class="fx-sub" style="color:var(--warning);">بەشێکی گەڕاوە</div>' : '')}</td>
                <td style="direction:ltr; font-size:12px;">${esc(r.date)}</td>
                <td style="font-size:12px;">${esc(r.cashier || 'خاوەنکار')}${(r.payment || {}).customer ? `<div class="fx-sub">👤 ${esc(r.payment.customer)}</div>` : ''}</td>
                <td style="font-size:12px;">${PAY_LABEL[payOf(r)]}</td>
                <td style="font-weight:900; color:${r.isReturn ? 'var(--danger)' : 'var(--success)'};">${num(Math.abs(r.totalNum))}</td>
                <td style="white-space:nowrap;"><button class="btn-delete-row" style="background-image:var(--grad-accent);" onclick="openSalesReceiptModal(${i})" title="بینین و پرێنت">👁</button>${canReturn ? `<button class="btn-delete-row" style="background-image:var(--grad-warning);" onclick="FX.returnFrom(${r.timestamp})" title="گەڕاندنەوە">↩️</button>` : ''}</td></tr>`;
        }).join('') || '<tr><td colspan="6" style="color:#999;">هیچ وەسڵێک نەدۆزرایەوە</td></tr>';
    }

    function invKeyForItem(it, inv) {
        if (it.code) { if (inv[it.code]) return { key: it.code, mult: it.mult || 1 }; const k = Object.keys(inv).find(x => (inv[x].packCode || '') === it.code); if (k) return { key: k, mult: it.mult || inv[k].packRatio || 10 }; }
        const nm = cleanName(it.name);
        const k = Object.keys(inv).find(x => inv[x].name === nm);
        if (!k) return null;
        return { key: k, mult: it.mult || (String(it.name).includes('(دەستە)') ? (inv[k].packRatio || 10) : 1) };
    }

    function returnFrom(ts) {
        const rec = load(K.sales, []).find(r => r.timestamp === ts); if (!rec || rec.isReturn) return;
        const done = rec.returned || {};
        const rows = rec.items.map((it, k) => {
            const left = it.qty - (done[k] || 0);
            return `<tr><td style="text-align:right;"><b>${esc(it.name)}</b></td><td>${it.qty}</td><td>${done[k] || 0}</td><td>${num(it.price)}</td>
                <td>${left > 0 ? `<input type="number" class="fx-ret-qty" data-k="${k}" min="0" max="${left}" value="0" style="min-height:38px;">` : '—'}</td></tr>`;
        }).join('');
        const box = modal(`<h3 class="fx-m-title">↩️ گەڕاندنەوە لە وەسڵی #${rcNo(rec)}</h3>
            <p class="fx-hint" style="text-align:center;">${esc(rec.date)} — ${PAY_LABEL[payOf(rec)]}${(rec.payment || {}).customer ? ' — 👤 ' + esc(rec.payment.customer) : ''}</p>
            <div class="table-responsive"><table class="data-table"><thead><tr><th>کاڵا</th><th>فرۆشراو</th><th>گەڕاوە پێشتر</th><th>نرخ</th><th>گەڕاندنەوە</th></tr></thead><tbody>${rows}</tbody></table></div>
            <div id="fxRetTotal" class="pay-change" style="margin-top:12px;"></div>
            <div class="top-btns" style="margin-top:12px;"><button class="btn btn-clear" id="fxRetOk">↩️ گەڕاندنەوە و پرێنت</button><button class="btn btn-add" onclick="FX.closeModal()">پاشگەزبوونەوە</button></div>`, true);
        const factor = rec.subTotal > 0 && rec.discount > 0 ? rec.totalNum / rec.subTotal : 1;
        const calc = () => {
            let t = 0;
            box.querySelectorAll('.fx-ret-qty').forEach(inp => {
                const k = +inp.dataset.k, max = rec.items[k].qty - (done[k] || 0);
                let q = parseFloat(inp.value) || 0; if (q > max) { q = max; inp.value = max; } if (q < 0) { q = 0; inp.value = 0; }
                t += q * rec.items[k].price;
            });
            const refund = Math.round(t * factor);
            const out = box.querySelector('#fxRetTotal');
            out.className = refund ? 'pay-change bad' : 'pay-change';
            out.innerHTML = refund ? `بڕی گەڕاندنەوە بۆ کڕیار: <b>${num(refund)}</b> دینار${factor !== 1 ? ' <small>(داشکاندنی وەسڵ حیساب کراوە)</small>' : ''}` : '';
            return refund;
        };
        box.querySelectorAll('.fx-ret-qty').forEach(i => i.addEventListener('input', calc));
        box.querySelector('#fxRetOk').onclick = () => {
            const picks = [];
            box.querySelectorAll('.fx-ret-qty').forEach(inp => { const q = parseFloat(inp.value) || 0; if (q > 0) picks.push({ k: +inp.dataset.k, q: q }); });
            if (!picks.length) return toast('عەدەدی ئەو کاڵایانە بنووسە کە دەگەڕێنرێنەوە!', 'error');
            const refund = calc();
            if (!confirm(`گەڕاندنەوەی ${num(refund)} دینار بۆ کڕیار؟`)) return;
            doReturn(ts, picks, factor);
        };
    }

    function doReturn(ts, picks, factor) {
        const all = load(K.sales, []);
        const rec = all.find(r => r.timestamp === ts); if (!rec) return;
        const inv = getInventory(); let invChanged = false;
        const items = []; let sub = 0, profit = 0;
        rec.returned = rec.returned || {};
        picks.forEach(({ k, q }) => {
            const it = rec.items[k];
            const t = q * it.price, unitProfit = it.qty ? (it.profit || 0) / it.qty : 0;
            sub += t; profit += unitProfit * q;
            items.push({ name: cleanName(it.name) + (String(it.name).includes('(دەستە)') ? ' (دەستە)' : '') + ' (گەڕاوە)', qty: q, price: it.price, total: -t, profit: -(unitProfit * q), code: it.code, mult: it.mult });
            rec.returned[k] = (rec.returned[k] || 0) + q;
            const m = invKeyForItem(it, inv);
            if (m && inv[m.key].qty !== undefined) { inv[m.key].qty += q * m.mult; invChanged = true; }
        });
        const refund = Math.round(sub * factor);
        const profitAdj = profit - (sub - refund);
        const now = new Date(), s = session();
        const ret = {
            timestamp: now.getTime(), date: now.toLocaleDateString('en-GB') + ' | ' + now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }),
            subTotal: -sub, discount: 0, totalNum: -refund, totalStr: (-refund).toLocaleString() + ' دینار', totalProfit: -profitAdj, currency: 'دینار',
            items: items, note: 'گەڕاندنەوە لە وەسڵی #' + rcNo(rec), isReturn: true, linkedTo: rec.timestamp,
            payment: { type: payOf(rec) === 'debt' ? 'debt' : 'cash', customer: (rec.payment || {}).customer || '' }
        };
        if (s && s.role !== 'owner') { ret.cashier = s.name; ret.cashierId = s.id; }
        all.unshift(ret);
        save(K.sales, all);
        if (invChanged) saveInventory(inv);
        const cust = (rec.payment || {}).customer;
        if (payOf(rec) === 'debt' && cust) addCustomerDebt(cust, -refund, 'گەڕاندنەوە لە وەسڵی #' + rcNo(rec));
        if (cust) {
            const c = customers();
            if (c[cust]) { c[cust].points = Math.max(0, (c[cust].points || 0) - Math.floor(refund / 1000 * (settings().pointsPer || 0))); c[cust].spent = Math.max(0, (c[cust].spent || 0) - refund); save(K.cust, c); }
        }
        logAct('sale', 'گەڕاندنەوە لەسەر وەسڵ', `وەسڵی #${rcNo(rec)} — ${items.map(i => cleanName(i.name) + ' × ' + i.qty).join('، ')} — ${num(refund)} دینار`);
        closeModal();
        try { loadSalesHistory(); calculateGeneralStats(); } catch (e) { }
        renderReceipts();
        openSalesReceiptModal(0, true, false);
        toast('گەڕاندنەوە تۆمارکرا و کاڵاکان گەڕانەوە مەخزەن.');
    }

    /* ================================================================
       ١٨. چارتی فرۆش
       ================================================================ */
    const chart = { range: 'days', metric: 'rev' };
    function setChart(k, v) {
        chart[k] = v;
        document.querySelectorAll(k === 'range' ? '#chartRangeSeg button' : '#chartMetricSeg button').forEach(b => b.classList.toggle('active', b.dataset.v === v));
        renderChart();
    }
    function chartBuckets() {
        const now = new Date(), out = [];
        if (chart.range === 'days') {
            for (let i = 13; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i); out.push({ from: d.getTime(), to: d.getTime() + 86400000, label: pad(d.getDate()) + '/' + pad(d.getMonth() + 1), full: d.toLocaleDateString('en-GB'), v: 0 }); }
        } else {
            for (let i = 11; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); const e = new Date(d.getFullYear(), d.getMonth() + 1, 1); out.push({ from: d.getTime(), to: e.getTime(), label: pad(d.getMonth() + 1) + '/' + String(d.getFullYear()).slice(2), full: pad(d.getMonth() + 1) + '/' + d.getFullYear(), v: 0 }); }
        }
        load(K.sales, []).forEach(r => {
            const b = out.find(x => r.timestamp >= x.from && r.timestamp < x.to);
            if (b) b.v += chart.metric === 'rev' ? (r.totalNum || 0) : (r.totalProfit || 0);
        });
        return out;
    }
    const kfmt = v => { const a = Math.abs(v); return (v < 0 ? '−' : '') + (a >= 1e6 ? (a / 1e6).toFixed(a >= 1e7 ? 0 : 1) + 'M' : a >= 1e3 ? Math.round(a / 1e3) + 'K' : Math.round(a)); };
    function niceMax(v) { if (v <= 0) return 1000; const p = Math.pow(10, Math.floor(Math.log10(v))); const n = v / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p; }
    function renderChart() {
        const host = $('salesChart'); if (!host) return;
        const data = chartBuckets();
        const W = 720, H = 260, L = 46, R = 10, T = 16, B = 30;
        const maxV = niceMax(Math.max(0, ...data.map(d => d.v))), minV = Math.min(0, ...data.map(d => d.v));
        const lo = minV < 0 ? -niceMax(-minV) : 0;
        const y = v => T + (H - T - B) * (1 - (v - lo) / (maxV - lo));
        const n = data.length, slot = (W - L - R) / n, bw = Math.max(6, Math.min(34, slot * 0.62));
        let svg = `<svg viewBox="0 0 ${W} ${H}" class="fx-chart-svg" role="img" aria-label="${chart.metric === 'rev' ? 'فرۆش' : 'قازانج'}">`;
        for (let i = 0; i <= 4; i++) {
            const v = lo + (maxV - lo) * i / 4, yy = y(v);
            svg += `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" class="g${v === 0 ? ' z' : ''}"/><text x="${L - 6}" y="${yy + 4}" class="ax" text-anchor="end">${kfmt(v)}</text>`;
        }
        const y0 = y(0);
        data.forEach((d, i) => {
            const cx = L + slot * i + slot / 2, x = cx - bw / 2;
            const top = y(Math.max(0, d.v)), bot = y(Math.min(0, d.v)), h = Math.max(0, bot - top), r = Math.min(4, h);
            if (h > 0.5) {
                const path = d.v >= 0
                    ? `M${x},${y0} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${y0} Z`
                    : `M${x},${y0} V${bot - r} Q${x},${bot} ${x + r},${bot} H${x + bw - r} Q${x + bw},${bot} ${x + bw},${bot - r} V${y0} Z`;
                svg += `<path d="${path}" class="bar${d.v < 0 ? ' neg' : ''}" data-i="${i}"/>`;
            }
            if (n <= 14 || i % 2 === 0) svg += `<text x="${cx}" y="${H - 10}" class="ax" text-anchor="middle">${d.label}</text>`;
            svg += `<rect x="${L + slot * i}" y="${T}" width="${slot}" height="${H - T - B}" class="hit" data-i="${i}"><title>${d.full}: ${num(d.v)} دینار</title></rect>`;
        });
        svg += '</svg>';
        const total = data.reduce((a, d) => a + d.v, 0);
        host.innerHTML = `<div class="fx-chart-head"><span>${chart.metric === 'rev' ? 'کۆی فرۆش' : 'کۆی قازانج'} (${chart.range === 'days' ? '١٤ ڕۆژ' : '١٢ مانگ'})</span><b>${num(total)} دینار</b></div>${svg}<div class="fx-tip" id="fxChartTip"></div>`;
        const tip = host.querySelector('#fxChartTip'), svgEl = host.querySelector('svg');
        svgEl.querySelectorAll('.hit').forEach(h => {
            h.addEventListener('mouseenter', () => {
                const d = data[+h.dataset.i];
                svgEl.querySelectorAll('.bar').forEach(b => b.classList.toggle('dim', b.dataset.i !== h.dataset.i));
                tip.innerHTML = `<div>${d.full}</div><b>${num(d.v)} دینار</b>`;
                tip.style.display = 'block';
                const hr = h.getBoundingClientRect(), pr = host.getBoundingClientRect();
                tip.style.left = Math.min(pr.width - 140, Math.max(0, hr.left - pr.left + hr.width / 2 - 70)) + 'px';
                tip.style.top = Math.max(0, (y(Math.max(0, d.v)) / H) * svgEl.getBoundingClientRect().height - 10) + 'px';
            });
            h.addEventListener('mouseleave', () => { tip.style.display = 'none'; svgEl.querySelectorAll('.bar').forEach(b => b.classList.remove('dim')); });
        });
    }

    /* ================================================================
       ١٩. ڕاپۆرتی PDF
       ================================================================ */
    function pdfPreset(p) {
        const n = new Date();
        $('pdfTo').value = todayStr();
        $('pdfFrom').value = p === 'today' ? todayStr() : dateStr(new Date(n.getFullYear(), n.getMonth(), 1));
    }
    function makePdf() {
        if (!$('pdfFrom').value || !$('pdfTo').value) pdfPreset('month');
        const fromS = $('pdfFrom').value, toS = $('pdfTo').value;
        const from = dayStart(fromS), to = dayStart(toS) + 86400000;
        if (to <= from) return toast('ماوەکە هەڵەیە!', 'error');
        const sales = load(K.sales, []).filter(r => r.timestamp >= from && r.timestamp < to);
        const exps = getExpenses().filter(e => e.timestamp >= from && e.timestamp < to);
        let rev = 0, ret = 0, prof = 0, cnt = 0; const pays = { cash: 0, card: 0, debt: 0 }; const items = {}; const cashiers = {}; const days = {};
        sales.forEach(r => {
            prof += r.totalProfit || 0;
            const dk = new Date(r.timestamp).toLocaleDateString('en-GB');
            days[dk] = days[dk] || { rev: 0, ret: 0, prof: 0, n: 0 };
            days[dk].prof += r.totalProfit || 0;
            if (r.isReturn) { ret += Math.abs(r.totalNum); days[dk].ret += Math.abs(r.totalNum); return; }
            cnt++; rev += r.totalNum; days[dk].rev += r.totalNum; days[dk].n++;
            pays[payOf(r)] += r.totalNum;
            const cn = r.cashier || 'خاوەنکار'; cashiers[cn] = cashiers[cn] || { n: 0, v: 0 }; cashiers[cn].n++; cashiers[cn].v += r.totalNum;
            r.items.forEach(it => { const k = cleanName(it.name); items[k] = items[k] || { q: 0, v: 0, p: 0 }; items[k].q += it.qty; items[k].v += it.total; items[k].p += it.profit || 0; });
        });
        const expT = exps.reduce((a, e) => a + (e.amount || 0), 0);
        const top = Object.keys(items).sort((a, b) => items[b].v - items[a].v).slice(0, 15);
        const row = (a, b, cls) => `<tr class="${cls || ''}"><td>${a}</td><td>${b}</td></tr>`;
        const html = `<!DOCTYPE html><html lang="ku" dir="rtl"><head><meta charset="UTF-8"><title>ڕاپۆرت ${fromS} - ${toS}</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Vazirmatn:wght@400;700;900&display=swap">
<style>
*{box-sizing:border-box;font-family:'Vazirmatn',Tahoma,sans-serif}body{margin:0;padding:28px;color:#0f172a;font-size:12.5px}
.hd{display:flex;justify-content:space-between;align-items:center;border-bottom:3px solid #0f766e;padding-bottom:14px;margin-bottom:18px}
.hd h1{margin:0;font-size:22px;color:#0f766e}.hd .m{text-align:left;font-size:12px;color:#475569}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:18px}.kpi{border:1px solid #e2e8f0;border-radius:12px;padding:10px 12px}
.kpi span{display:block;font-size:11px;color:#64748b}.kpi b{font-size:17px}.kpi.net{background:#f0fdfa;border-color:#0f766e}
h2{font-size:14px;margin:18px 0 8px;color:#0f766e}table{width:100%;border-collapse:collapse;margin-bottom:8px}
th,td{border-bottom:1px solid #e2e8f0;padding:6px 8px;text-align:right}th{background:#f1f5f9;font-size:11.5px}td:not(:first-child),th:not(:first-child){text-align:center}
.two{display:grid;grid-template-columns:1fr 1fr;gap:18px}.neg{color:#dc2626}.ft{margin-top:24px;font-size:10.5px;color:#94a3b8;text-align:center}
@page{size:A4;margin:12mm}
</style></head><body>
<div class="hd"><div><h1>${SHOP}</h1><div>ڕاپۆرتی فرۆش و قازانج</div></div><div class="m">ماوە: ${fromS} تا ${toS}<br>دروستکراو: ${fmtTs(Date.now())}</div></div>
<div class="kpis">
<div class="kpi"><span>کۆی فرۆش (${cnt} وەسڵ)</span><b>${num(rev)}</b></div>
<div class="kpi"><span>گەڕاوە</span><b class="neg">${num(ret)}</b></div>
<div class="kpi"><span>قازانجی فرۆش</span><b>${num(prof)}</b></div>
<div class="kpi"><span>خەرجی</span><b class="neg">${num(expT)}</b></div>
<div class="kpi net" style="grid-column:span 2"><span>خێری سافی (قازانج − خەرجی)</span><b class="${prof - expT < 0 ? 'neg' : ''}">${num(prof - expT)} دینار</b></div>
<div class="kpi" style="grid-column:span 2"><span>سافی داهات (فرۆش − گەڕاوە)</span><b>${num(rev - ret)} دینار</b></div>
</div>
<div class="two"><div><h2>💳 جۆری پارەدان</h2><table>${row('کاش', num(pays.cash))}${row('کارت / FIB', num(pays.card))}${row('قەرز', num(pays.debt))}</table></div>
<div><h2>👤 کاشێرەکان</h2><table><tr><th>کاشێر</th><th>وەسڵ</th><th>فرۆش</th></tr>${Object.keys(cashiers).map(c => `<tr><td>${esc(c)}</td><td>${cashiers[c].n}</td><td>${num(cashiers[c].v)}</td></tr>`).join('') || '<tr><td colspan="3">—</td></tr>'}</table></div></div>
<h2>🏆 زۆرترین کاڵای فرۆشراو</h2><table><tr><th>کاڵا</th><th>عەدەد</th><th>فرۆش</th><th>قازانج</th></tr>${top.map(k => `<tr><td>${esc(k)}</td><td>${items[k].q}</td><td>${num(items[k].v)}</td><td>${num(items[k].p)}</td></tr>`).join('') || '<tr><td colspan="4">—</td></tr>'}</table>
<h2>📅 ڕۆژانە</h2><table><tr><th>ڕێکەوت</th><th>وەسڵ</th><th>فرۆش</th><th>گەڕاوە</th><th>قازانج</th></tr>${Object.keys(days).sort((a, b) => { const p = s => s.split('/').reverse().join(''); return p(a) < p(b) ? -1 : 1; }).map(d => `<tr><td>${d}</td><td>${days[d].n}</td><td>${num(days[d].rev)}</td><td>${num(days[d].ret)}</td><td>${num(days[d].prof)}</td></tr>`).join('') || '<tr><td colspan="5">—</td></tr>'}</table>
<h2>💸 خەرجییەکان</h2><table><tr><th>جۆر</th><th>ڕێکەوت</th><th>بڕ</th></tr>${exps.map(e => `<tr><td>${esc(e.name)}</td><td>${esc(e.date || '')}</td><td>${num(e.amount)}</td></tr>`).join('') || '<tr><td colspan="3">—</td></tr>'}</table>
<div class="ft">${SHOP} — سیستەمی کاشێری زیرەک</div>
</body></html>`;
        let fr = $('fxPdfFrame');
        if (fr) fr.remove();
        fr = document.createElement('iframe');
        fr.id = 'fxPdfFrame';
        fr.style.cssText = 'position:fixed; width:0; height:0; border:0; left:-9999px;';
        document.body.appendChild(fr);
        const doc = fr.contentWindow.document;
        doc.open(); doc.write(html); doc.close();
        logAct('money', 'ڕاپۆرتی PDF', `${fromS} تا ${toS}`);
        const go = () => { try { fr.contentWindow.focus(); fr.contentWindow.print(); } catch (e) { toast('نەتوانرا پرێنت بکرێت', 'error'); } };
        if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(() => setTimeout(go, 150)); else setTimeout(go, 800);
    }

    /* ================================================================
       ٢٠. باکئەپی خۆکار
       ================================================================ */
    function autoBackupCheck() {
        const s = settings(), sess = session();
        if (!s.autoBackup || !sess || sess.role !== 'owner') return;
        if (localStorage.getItem('fxLastAutoBackup') === todayStr()) return;
        try {
            exportData();
            localStorage.setItem('fxLastAutoBackup', todayStr());
            localStorage.setItem('khalkhalanLastBackupReminder', String(Date.now()));
            const b = $('backupReminderBanner'); if (b) b.remove();
            toast('💾 باکئەپی ڕۆژانە خۆکارانە دابەزێنرا.');
        } catch (e) { }
    }
    function toggleAutoBackup() { saveSetting({ autoBackup: !settings().autoBackup }); fillSettings(); }
    function fillSettings() {
        const s = settings();
        if ($('setCashFloat')) $('setCashFloat').value = s.cashFloat ? num(s.cashFloat) : '';
        if ($('setPointsPer')) $('setPointsPer').value = s.pointsPer;
        if ($('setPointValue')) $('setPointValue').value = s.pointValue;
        const b = $('autoBackupBtn');
        if (b) { b.textContent = '💾 باکئەپی خۆکاری ڕۆژانە: ' + (s.autoBackup ? 'چالاک' : 'ناچالاک'); b.style.opacity = s.autoBackup ? '1' : '.6'; }
    }
    function saveSettings() {
        const patch = { cashFloat: unformat($('setCashFloat').value), pointsPer: Math.max(0, parseFloat($('setPointsPer').value) || 0), pointValue: Math.max(0, parseFloat($('setPointValue').value) || 0) };
        saveSetting(patch);
        logAct('money', 'گۆڕینی ڕێکخستن', `پارەی سەرەتا ${num(patch.cashFloat)} — خاڵ ${patch.pointsPer}/1000 — بەها ${patch.pointValue}`);
        toast('ڕێکخستنەکان پاشەکەوت کران.');
    }

    /* ================================================================
       ٢١. دۆخی پاشەکەوتکردن
       ================================================================ */
    function syncChip() {
        let chip = $('syncChip');
        if (!chip) {
            const bar = document.querySelector('.live-clock-bar'); if (!bar) return null;
            chip = document.createElement('span'); chip.id = 'syncChip'; chip.className = 'sync-chip'; bar.appendChild(chip);
        }
        return chip;
    }
    function paintSync() {
        const c = syncChip(); if (!c) return;
        if (typeof db === 'undefined') { c.className = 'sync-chip local'; c.innerHTML = '<i></i> پاشەکەوت لەسەر ئەم ئامێرە'; const lb = localStorage.getItem('fxLastAutoBackup'); c.title = 'داتاکان لە localStorage دان. باکئەپ بەردەوام دابەزێنە' + (lb ? ' — دوایین باکئەپی خۆکار: ' + lb : ''); }
        else if (!navigator.onLine) { c.className = 'sync-chip off'; c.innerHTML = '<i></i> ئۆفلاین — داتا لە ئامێرەکە پارێزراوە'; c.title = 'کاتێک ئینتەرنێت گەڕایەوە خۆکارانە دەنێردرێت'; }
        else if (pending > 0) { c.className = 'sync-chip busy'; c.innerHTML = '<i></i> ناردن بۆ کڵاود...'; c.title = ''; }
        else { c.className = 'sync-chip ok'; c.innerHTML = '<i></i> کڵاود نوێیە'; c.title = 'هەموو داتاکان چوونەتە سەر کڵاود'; }
    }
    function markPending() {
        pending++;
        paintSync();
        clearTimeout(syncTimer);
        syncTimer = setTimeout(() => {
            const fin = () => { pending = 0; paintSync(); };
            try {
                if (navigator.onLine && typeof db !== 'undefined' && db && typeof db.waitForPendingWrites === 'function') db.waitForPendingWrites().then(fin, fin);
                else if (navigator.onLine) setTimeout(fin, 600);
            } catch (e) { fin(); }
        }, 400);
    }
    window.addEventListener('online', () => { paintSync(); if (pending) markPending(); });
    window.addEventListener('offline', paintSync);

    /* ================================================================
       گرێدان بە تابەکانەوە
       ================================================================ */
    const onTab = {
        'tab-sales': () => { updateChange(); updatePoints(); },
        'tab-stats': () => { renderChart(); if (!$('pdfFrom').value) pdfPreset('month'); },
        'tab-stock': renderOrderList,
        'tab-receipts': renderReceipts,
        'tab-purchase': () => { if (!$('purDate').value) $('purDate').value = todayStr(); renderPur(); renderPurHist(); },
        'tab-stocktake': () => { renderSt(); renderStHist(); },
        'tab-prices': () => { bulkPreview(); renderUsd(); },
        'tab-customers': renderCustomers,
        'tab-activity': renderActivity,
        'tab-backup': fillSettings,
        'tab-cashiers': renderCashCounts
    };
    (function hookTabs() {
        const prev = window.switchTab;
        window.switchTab = function (tabId) {
            prev.apply(this, arguments);
            const t = $(tabId);
            if (t && t.classList.contains('active') && onTab[tabId]) { try { onTab[tabId](); } catch (e) { console.log(e); } }
        };
        const prevRefresh = window.refreshUI;
        window.refreshUI = function () {
            if (typeof prevRefresh === 'function') prevRefresh.apply(this, arguments);
            const t = document.querySelector('.tab-content.active');
            if (t && onTab[t.id] && !t.contains(document.activeElement)) { try { onTab[t.id](); } catch (e) { } }
        };
        const prevToggle = window.toggleReturnMode;
        window.toggleReturnMode = function () { prevToggle.apply(this, arguments); updatePoints(); };
    })();

    // دەستپێک
    const s0 = settings();
    if (s0.usdRate > 0 && $('dollarRateSales')) $('dollarRateSales').value = num(s0.usdRate);
    setPayType('cash');
    paintSync();

    return {
        // پارەدان
        setPayType, updateChange, quickCash, custSearch, redeem, cancelRedeem,
        // وەسڵ
        sendReceiptWA, renderReceipts, returnFrom,
        // کڕین
        purSearch, purAddTyped, purSet, purDel, purCalc, savePurchase, viewPurchase,
        // جەرد
        stSearch, stAddTyped, stAddAll, stSet, stDel, stClear, stApply, viewSt,
        // نرخ
        bulkPreview, bulkPick, bulkToggleAll, bulkApply, usdApplyRate, usdSet, usdRemove, phSearch,
        // داواکاری
        sendOrderList, copyOrderList, orderPick: (c, on) => { if (on) orderOff.delete(c); else orderOff.add(c); }, orderSet: (c, v) => { orderEdit[c] = Math.max(0, parseFloat(v) || 0); },
        // کڕیار
        saveCustomer, editCustomer, deleteCustomer, adjustPoints, renderCustomers, custWA, debtRemind,
        // ڕاپۆرت
        setChart, pdfPreset, makePdf, renderActivity,
        // ڕێکخستن
        toggleAutoBackup, saveSettings,
        closeModal, logAct
    };
})();
