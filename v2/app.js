// Dark mode — apply immediately to prevent flash
(function() {
    const stored = localStorage.getItem('theme');
    if (stored !== 'light') {
        document.body.classList.add('dark');
    }
})();

function t(key, vars = {}) {
    return window.I18n ? window.I18n.t(key, vars) : key;
}

function tCommodity(name) {
    return window.I18n ? window.I18n.commodityLabel(name) : name;
}

function tAbbr(name) {
    return window.I18n ? window.I18n.commodityAbbr(name) : name.slice(0, 2).toUpperCase();
}

function tPos(pos) {
    return window.I18n ? window.I18n.positionLabel(pos) : pos;
}

const LIVE_DATE = '2026-06-24';
const EXPERIMENTAL_LIVE_DATE = '2026-07-20';

// Commodity list
const COMMODITIES = [
    'Aluminium',
    'Cotton',
    'Gold',
    'Coffee',
    'Cocoa',
    'Copper',
    'Natural Gas',
    'Oil Brent',
    'Silver',
    'Sugar'
];

// Yahoo Finance ticker mapping
const COMMODITY_TICKERS = {
    'Gold': 'GC=F',
    'Silver': 'SI=F',
    'Copper': 'HG=F',
    'Sugar': 'SB=F',
    'Oil Brent': 'BZ=F',
    'Natural Gas': 'NG=F',
    'Cotton': 'CT=F',
    'Coffee': 'KC=F',
    'Cocoa': 'CC=F',
    'Aluminium': 'ALI=F'
};

// Default signals (all zero — updated by signals.json)
const DEFAULT_SIGNALS = {
    'Gold': 0,
    'Silver': 0,
    'Copper': 0,
    'Sugar': 0,
    'Oil Brent': 0,
    'Natural Gas': 0,
    'Cotton': 0,
    'Coffee': 0,
    'Cocoa': 0,
    'Aluminium': 0
};

// State
let signals = { ...DEFAULT_SIGNALS };
let signalsDate = '';
let signalsTimestamp = ''; // Full ISO timestamp from signals.json
let signalsMarketClosed = []; // Commodities with no bar on the max signal date (forward-filled)
let signalsAsOf = {}; // Per-commodity last bar date

let longOnlyMode = false; // Toggle for Long-Only allocation mode
let relatedStocksData = null; // Cache for related stocks data
let fundTop10Data = null; // Cache for separate fund project data
let fundsUnlocked = false; // Separate fund project tab is password gated

// Shared password for the #funds tab. Anyone with it can open the tab.
// This is a soft gate only — the constant is public and fond_top10.json is not protected.
const FUNDS_PASSWORD = 'vogeldernacht';
const FUNDS_UNLOCK_KEY = 'funds_unlocked';

let signalHistory = []; // Historical signals from localStorage: [{date, signals}]

// Risk model toggle
// 'high' = original risk model (semi vol), displayed as Lågriskmodell
// 'exp'  = experimental model, displayed as Högriskmodell
let currentRiskModel = 'high'; // 'high' | 'exp'
let signalsExperimental = { ...DEFAULT_SIGNALS };
let historicalDataExperimental = [];

// Historical performance data
// Format: { date: 'YYYY-MM-DD', predictions: { commodity: signal }, actuals: { commodity: priceChange } }
let historicalData = [];
let bestAnnualizedReturn = 0;

// History data (daily_predictions.json, ~12 MB) is fetched lazily on the first
// visit to the Historical Performance tab so the portfolio view stays light.
let historyLoaded = false;
let historyLoading = null;

// Pre-computed equity curves from Python pipeline
let equityCurveData = null;
let metricsDataGlobal = null; // cached portfolio_metrics.json for risk model switching
let commodityMetricsData = null; // cached commodity_metrics.json for long/short table
let experimentalEquityCurveData = null;

// Load signal history from localStorage
function loadSignalHistory() {
    try {
        const stored = localStorage.getItem('signalHistory');
        if (stored) {
            signalHistory = JSON.parse(stored);
        }
    } catch (e) {
        console.warn('Failed to load signal history:', e);
        signalHistory = [];
    }
}

// Save signal history to localStorage
function saveSignalHistory() {
    try {
        localStorage.setItem('signalHistory', JSON.stringify(signalHistory.slice(0, 30)));
    } catch (e) {
        console.warn('Failed to save signal history:', e);
    }
}

function saveAllocationSnapshot() {
    try {
        const result = calculatePortfolio(getActiveSignals());
        const snapshot = {
            date: signalsDate,
            longShort: {},
            longOnly: {}
        };
        result.longShort.forEach(a => { snapshot.longShort[a.commodity] = a.percentage; });
        result.longOnly.forEach(a => { snapshot.longOnly[a.commodity] = a.percentage; });
        let history = JSON.parse(localStorage.getItem('allocationHistory') || '[]');
        const existingIdx = history.findIndex(e => e.date === snapshot.date);
        if (existingIdx === -1) {
            history.unshift(snapshot);
            localStorage.setItem('allocationHistory', JSON.stringify(history.slice(0, 30)));
        }
    } catch (e) {
        console.warn('Failed to save allocation snapshot:', e);
    }
}

// Get last N trading days from history (excluding current)
function getRecentHistory(count) {
    return signalHistory.slice(1, count + 1);
}

// Compute allocation % change vs previous trading day
function computeAllocationChange() {
    const mode = longOnlyMode ? 'longOnly' : 'longShort';
    const todayResult = calculatePortfolio(getActiveSignals());
    const todayMap = {};
    todayResult[mode].forEach(a => { todayMap[a.commodity] = a.percentage; });

    const history = JSON.parse(localStorage.getItem('allocationHistory') || '[]');
    if (history.length < 2) return null;

    const yesterday = history[1][mode] || {};
    const changes = {};
    COMMODITIES.forEach(c => {
        changes[c] = (todayMap[c] || 0) - (yesterday[c] || 0);
    });
    return changes;
}

// Find yesterday's signals: try localStorage history first,
// fall back to most recent entry in daily_predictions.json
// Load daily signals from external source
async function loadDailySignals() {
    try {
        const response = await fetch('/signals.json');
        if (!response.ok) {
            console.log('No signals file found, using defaults');
            return;
        }
        
        const data = await response.json();
        signalsDate = data.date;
        signalsTimestamp = data.timestamp || data.date;
        signalsMarketClosed = Array.isArray(data.market_closed) ? data.market_closed : [];
        signalsAsOf = data.as_of || {};
        
        // Update signals (Lågriskmodell)
        COMMODITIES.forEach(commodity => {
            if (data.signals.hasOwnProperty(commodity)) {
                signals[commodity] = data.signals[commodity];
            }
        });
        // Update experimental-model signals (displayed as Högriskmodell)
        if (data.signals_experimental) {
            COMMODITIES.forEach(commodity => {
                if (data.signals_experimental.hasOwnProperty(commodity)) {
                    signalsExperimental[commodity] = data.signals_experimental[commodity];
                }
            });
        }
        
        // Store in history if not already present
        const existingIdx = signalHistory.findIndex(e => e.date === data.date);
        if (existingIdx === -1) {
            signalHistory.unshift({ date: data.date, signals: { ...signals } });
            saveSignalHistory();
        }
        
        // Remove skeletons
        hideSkeletons();
        
        // Show notification
        const timestamp = new Date(data.timestamp || data.date).toLocaleString();
        console.log(`Signals loaded from ${timestamp}`);
        
        saveAllocationSnapshot();
        renderAllocation();
        
    } catch (error) {
        console.error('Error loading daily signals:', error);
        hideSkeletons();
    }
}

// Format date for display (skip to Monday if weekend)
function getAllocationDate(dateStr) {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    const day = d.getDay();
    if (day === 0) d.setDate(d.getDate() + 1);  // Sunday → Monday
    if (day === 6) d.setDate(d.getDate() + 2);   // Saturday → Monday
    const locale = window.I18n && I18n.getLang() === 'sv' ? 'sv-SE' : 'en-US';
    return d.toLocaleDateString(locale, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
}

function getForecastDate(dateStr, timestampStr) {
    const ts = timestampStr ? new Date(timestampStr) : new Date(dateStr);
    const date = new Date(dateStr);
    const marketOpenHourUTC = 13;
    const dayOfWeek = ts.getUTCDay();
    const hourUTC = ts.getUTCHours();
    const minuteUTC = ts.getUTCMinutes();
    const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
    const isBeforeMarketOpen = hourUTC < marketOpenHourUTC ||
        (hourUTC === marketOpenHourUTC && minuteUTC === 0);
    if (isWeekend) {
        const d = new Date(date);
        const day = d.getDay();
        if (day === 5) d.setDate(d.getDate() + 3);
        else if (day === 6) d.setDate(d.getDate() + 2);
        else if (day === 0) d.setDate(d.getDate() + 1);
        else d.setDate(d.getDate() + 1);
        return d;
    }
    if (isBeforeMarketOpen) {
        return date;
    }
    const d = new Date(dateStr);
    const day = d.getDay();
    if (day === 5) {
        d.setDate(d.getDate() + 3);
    } else if (day === 6) {
        d.setDate(d.getDate() + 2);
    } else {
        d.setDate(d.getDate() + 1);
    }
    return d;
}

function openSiteUpdateModal() {
    const modal = document.getElementById('siteUpdateModal');
    if (modal) {
        modal.classList.remove('hidden');
        document.body.style.overflow = 'hidden';
    }
}

function openHelpStartModal() {
    const modal = document.getElementById('helpStartModal');
    if (modal) {
        modal.classList.remove('hidden');
        document.body.style.overflow = 'hidden';
    }
}

function closeHelpStartModal() {
    const modal = document.getElementById('helpStartModal');
    if (modal) {
        modal.classList.add('hidden');
        document.body.style.overflow = '';
    }
}

function closeSiteUpdateModal() {
    const modal = document.getElementById('siteUpdateModal');
    if (modal) {
        modal.classList.add('hidden');
        document.body.style.overflow = '';
    }
}

// Close modal on Escape key
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        closeSiteUpdateModal();
        closeHelpStartModal();
        closeFundsLockModal();
    }
});

// Close modal on overlay click
document.addEventListener('click', (e) => {
    if (e.target.id === 'siteUpdateModal') {
        closeSiteUpdateModal();
    }
    if (e.target.id === 'helpStartModal') {
        closeHelpStartModal();
    }
    if (e.target.id === 'fundsLockModal') {
        closeFundsLockModal();
    }
});

// Initialize site update button — also set up inline as a fallback
function initSiteUpdateButton() {
    const btn = document.getElementById('siteUpdateBtn');
    if (btn) {
        btn.addEventListener('click', openSiteUpdateModal);
    }
    const helpBtn = document.getElementById('helpStartBtn');
    if (helpBtn) {
        helpBtn.addEventListener('click', openHelpStartModal);
    }
}

// Direct onclick fallback for the button
document.addEventListener('DOMContentLoaded', () => {
    const btn = document.getElementById('siteUpdateBtn');
    if (btn && !btn._handlerAttached) {
        btn.addEventListener('click', openSiteUpdateModal);
        btn._handlerAttached = true;
    }
    const helpBtn = document.getElementById('helpStartBtn');
    if (helpBtn && !helpBtn._handlerAttached) {
        helpBtn.addEventListener('click', openHelpStartModal);
        helpBtn._handlerAttached = true;
    }
});

// On phones, long info paragraphs collapse behind a "show more" toggle.
// The how-to card collapses to its heading on all screen sizes.
function initMobileCollapsibles() {
    if (window.matchMedia('(max-width: 768px)').matches) {
        document.querySelectorAll('main p.info').forEach(p => {
            if (p.dataset.collapsibleInit) return;
            p.dataset.collapsibleInit = '1';
            if ((p.textContent || '').length < 220) return;
            p.classList.add('info-collapsed');
            const toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.className = 'info-toggle-btn';
            toggle.setAttribute('data-i18n', 'showMore');
            toggle.textContent = t('showMore');
            toggle.addEventListener('click', () => {
                const collapsed = p.classList.toggle('info-collapsed');
                toggle.setAttribute('data-i18n', collapsed ? 'showMore' : 'showLess');
                toggle.textContent = t(collapsed ? 'showMore' : 'showLess');
            });
            p.insertAdjacentElement('afterend', toggle);
        });
    }

    const howtoCard = document.querySelector('.howto-card');
    const howtoHeading = howtoCard && howtoCard.querySelector('h2');
    if (howtoHeading && !howtoHeading._handlerAttached) {
        howtoHeading._handlerAttached = true;
        howtoHeading.addEventListener('click', () => {
            howtoCard.classList.toggle('howto-expanded');
        });
    }
}

// Hide all skeleton loaders
function hideSkeletons() {
    document.querySelectorAll('.skeleton').forEach(el => el.remove());
}

// Toast notification system
function showToast(message, type = 'success', duration = 3500) {
    const container = document.getElementById('toastContainer');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    const icons = { success: '✓', error: '✗', warning: '⚠', info: 'ℹ' };
    toast.innerHTML = `<span style="font-size:1.1rem;font-weight:700">${icons[type] || 'ℹ'}</span> ${message}`;
    container.appendChild(toast);

    setTimeout(() => {
        toast.classList.add('toast-out');
        setTimeout(() => toast.remove(), 260);
    }, duration);
}

// Modal dialog
let modalResolve = null;

function showModal(title, bodyHTML) {
    return new Promise((resolve) => {
        modalResolve = resolve;
        const overlay = document.getElementById('modalOverlay');
        const titleEl = document.getElementById('modalTitle');
        const bodyEl = document.getElementById('modalBody');
        const confirmBtn = document.getElementById('modalConfirmBtn');
        const cancelBtn = document.getElementById('modalCancelBtn');
        const closeBtn = document.getElementById('modalCloseBtn');

        titleEl.textContent = title;
        bodyEl.innerHTML = bodyHTML;
        if (window.I18n) I18n.apply();
        overlay.classList.remove('hidden');

        function cleanup(result) {
            overlay.classList.add('hidden');
            modalResolve = null;
            confirmBtn.removeEventListener('click', onConfirm);
            cancelBtn.removeEventListener('click', onCancel);
            closeBtn.removeEventListener('click', onCancel);
        }

        function onConfirm() {
            cleanup(true);
            resolve(true);
        }

        function onCancel() {
            cleanup(false);
            resolve(false);
        }

        confirmBtn.addEventListener('click', onConfirm);
        cancelBtn.addEventListener('click', onCancel);
        closeBtn.addEventListener('click', onCancel);
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) onCancel();
        });
        document.addEventListener('keydown', function handler(e) {
            if (e.key === 'Escape') { onCancel(); document.removeEventListener('keydown', handler); }
        });
    });
}

// Dark mode toggle
function setupThemeToggle() {
    const btn = document.getElementById('themeToggle');
    if (!btn) return;
    const updateBtn = () => {
        btn.textContent = document.body.classList.contains('dark') ? '☀️' : '🌙';
        btn.setAttribute('aria-label', document.body.classList.contains('dark') ? t('switchLight') : t('switchDark'));
    };
    updateBtn();
    btn.addEventListener('click', () => {
        document.body.classList.toggle('dark');
        localStorage.setItem('theme', document.body.classList.contains('dark') ? 'dark' : 'light');
        updateBtn();
        drawPerformanceChart();
    });
}

// Redraw chart on resize
let resizeTimer;
window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(drawPerformanceChart, 100);
});

// Initialize the application
function refreshLanguageUI() {
    if (window.I18n) I18n.apply();
    setupRiskModelBar();
    renderAllocation();
    renderHistoryAllocations();
    renderHistoryTable();
    renderPerformanceStats();
    loadModelPerformance();
    if (relatedStocksData) {
        displayRelatedStocks(relatedStocksData);
    }
    if (fundTop10Data) {
        displayFundTop10(fundTop10Data);
    }
    drawPerformanceChart();

    // Update HTML title/aria-label attributes
    const themeBtn = document.getElementById('themeToggle');
    if (themeBtn) {
        const isDark = document.body.classList.contains('dark');
        themeBtn.title = isDark ? t('switchLight') : t('switchDark');
        themeBtn.setAttribute('aria-label', isDark ? t('switchLight') : t('switchDark'));
    }
    const closeBtn = document.getElementById('modalCloseBtn');
    if (closeBtn) closeBtn.setAttribute('aria-label', t('modalCancel'));
    updateAllocModeLabel();
}

async function init() {
    try {
        if (window.I18n) {
            I18n.init();
            I18n.onLangChange(refreshLanguageUI);
            I18n.onLangChange(updateFundsLockUI);
        }
        initMobileCollapsibles();
        setupThemeToggle();
        loadSignalHistory();
        setupEventListeners();
        setupFundsLock();
        setupTabNavigation();
        setupAboutModelPage();
        setupRiskModelBar();
        initSiteUpdateButton();
        loadRelatedStocks();
        loadFundTop10();
        loadDailySignals();
        loadModelPerformance();
        renderAllocation();
    } catch (e) {
        console.error('Init error:', e);
    }
}



// Get CSS class based on signal value
function getSignalClass(value) {
    if (value > 0) return 'positive';
    if (value < 0) return 'negative';
    return 'neutral';
}

// Setup event listeners
function setupEventListeners() {

    
    const allocToggle = document.getElementById('allocModeToggle');
    if (allocToggle) {
        allocToggle.addEventListener('click', () => {
            switchTradingMode(longOnlyMode ? 'long_short' : 'long_only');
        });
    }
}

function updateAllocModeLabel() {
    const textEl = document.getElementById('allocModeText');
    if (textEl) {
        textEl.textContent = longOnlyMode ? t('allocModeLongOnly') : t('allocModeLongShort');
        textEl.dataset.i18n = longOnlyMode ? 'allocModeLongOnly' : 'allocModeLongShort';
    }
    const toggleEl = document.getElementById('allocModeToggle');
    if (toggleEl) {
        toggleEl.title = longOnlyMode ? t('allocModeLongShort') : t('allocModeLongOnly');
        toggleEl.classList.toggle('long-only', longOnlyMode);
    }
    updateModeBar();
}

// Sticky-bar toggles are rendered into #modeBar. The risk-model row (portfolio
// tab) picks Lågriskmodell/Högriskmodell; the allocation row controls whether
// short positions are included or only longs.
function updateModeBar() {
    document.querySelectorAll('#modeBar .risk-tab[data-mode]').forEach(btn => {
        const isActive = longOnlyMode
            ? btn.dataset.mode === 'long_only'
            : btn.dataset.mode === 'long_short';
        btn.classList.toggle('risk-tab-active', isActive);
    });
}

function switchTradingMode(mode) {
    longOnlyMode = mode === 'long_only';
    updateAllocModeLabel();
    renderAllocation();
    renderHistoryAllocations();
    renderHistoryTable();
    renderPerformanceStats();
    // Re-render the per-commodity summary from the already loaded JSON.
    const summaryEl = document.getElementById('commoditySummary');
    if (commodityMetricsData && summaryEl) {
        summaryEl.innerHTML = renderCommoditySummary(commodityMetricsData);
    }
    // The models table swaps to pipeline long-only metrics in this mode.
    loadModelPerformance();
}

// Calculate portfolio allocations
function calculatePortfolio(signalsToUse = signals) {
    return {
        longOnly: calculateLongOnly(signalsToUse),
        longShort: calculateLongShort(signalsToUse)
    };
}

// Render signal strength dots
function getActiveSignals() {
    if (currentRiskModel === 'exp') return signalsExperimental;
    return signals;
}

function getActiveHistoricalData() {
    if (currentRiskModel === 'exp') return historicalDataExperimental;
    return historicalData;
}

function renderSignalDots() {
    const container = document.getElementById('signalDots');
    if (!container) return;

    const activeSignals = getActiveSignals();

    const headingEl = document.getElementById('signalStrengthHeading');
    const infoEl = document.getElementById('signalStrengthInfo');
    if (headingEl) headingEl.textContent = t('signalStrength');
    if (infoEl) infoEl.textContent = t('signalStrengthInfo');

    // Market-closed note (red, directly after signalStrengthInfo): shown when
    // one or more commodities had no bar today and their signal is
    // forward-filled from the previous trading day.
    if (infoEl) {
        let closedEl = document.getElementById('marketClosedNote');
        if (signalsMarketClosed && signalsMarketClosed.length > 0) {
            if (!closedEl) {
                closedEl = document.createElement('p');
                closedEl.id = 'marketClosedNote';
                closedEl.className = 'market-closed-note';
                infoEl.insertAdjacentElement('afterend', closedEl);
            }
            const names = signalsMarketClosed.map(c => tCommodity(c)).join(', ');
            closedEl.textContent = t('marketClosedNote', { commodities: names, dates: signalsDate });
            closedEl.style.display = '';
        } else if (closedEl) {
            closedEl.style.display = 'none';
        }
    }

    // Add update timestamp info next to heading
    if (headingEl && signalsDate) {
        let updateInfoEl = document.getElementById('signalUpdateInfo');
        if (!updateInfoEl) {
            updateInfoEl = document.createElement('span');
            updateInfoEl.id = 'signalUpdateInfo';
            updateInfoEl.className = 'signal-update-info';
            headingEl.insertAdjacentElement('afterend', updateInfoEl);
        }
        const updatedDate = new Date(signalsTimestamp || signalsDate);
        const locale = window.I18n && I18n.getLang() === 'sv' ? 'sv-SE' : 'en-US';
        const forecastDate = getForecastDate(signalsDate, signalsTimestamp);
        const updatedStr = updatedDate.toLocaleString(locale, {
            year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', hour12: false
        }).replace(',', '');
        const forecastStr = forecastDate.toLocaleDateString(locale, {
            year: 'numeric', month: '2-digit', day: '2-digit'
        });
        updateInfoEl.textContent = `  ${t('signalsUpdated')} ${updatedStr} ${t('forForecastOf')} ${forecastStr}`;
    }

    const hasData = COMMODITIES.some(c => activeSignals[c] !== 0);

    container.innerHTML = '';

    COMMODITIES.forEach(commodity => {
        const signal = activeSignals[commodity];
        const absSignal = Math.abs(signal);

        const dot = document.createElement('div');
        dot.className = 'signal-dot';
        dot.title = `${tCommodity(commodity)}: ${signal >= 0 ? '+' : ''}${signal.toFixed(2)}`;

        const circle = document.createElement('div');
        circle.className = 'signal-dot-circle';

        let bgColor;
        if (signal > 0) {
            const intensity = Math.min(absSignal, 1);
            const lightness = 30 - intensity * 4;
            bgColor = `hsl(142, 72%, ${lightness}%)`;
        } else if (signal < 0) {
            const intensity = Math.min(absSignal, 1);
            const lightness = 34 - intensity * 8;
            bgColor = `hsl(0, 72%, ${lightness}%)`;
        } else {
            bgColor = '#6b7280';
        }
        circle.style.background = bgColor;
        circle.textContent = tAbbr(commodity);

        const label = document.createElement('div');
        label.className = 'signal-dot-label';
        label.textContent = tCommodity(commodity);

        const value = document.createElement('div');
        value.className = `signal-dot-value ${getSignalClass(signal)}`;
        value.textContent = signal >= 0 ? '+' : '';
        value.textContent += signal.toFixed(2);

        dot.appendChild(circle);
        dot.appendChild(label);
        dot.appendChild(value);
        container.appendChild(dot);
    });
}

// Render current allocation
function renderAllocation() {
    const result = calculatePortfolio(getActiveSignals());
    const mode = longOnlyMode ? 'longOnly' : 'longShort';
    const alloc = result[mode];
    
    renderSignalDots();

    const dateEl = document.getElementById('allocationDate');
    if (dateEl) {
        dateEl.textContent = getAllocationDate(signalsDate);
    }
    
    const changes = computeAllocationChange() || {};
    displayAllocation(alloc, 'currentDayChart', 'currentDayTable', changes);
}

function displayAllocation(allocations, chartId, tableId, changes) {
    const chartContainer = document.getElementById(chartId);
    const tableContainer = document.getElementById(tableId);
    if (!chartContainer) return;
    
    chartContainer.innerHTML = '';
    
    const nonZeroAllocations = allocations.filter(item => Math.abs(item.percentage) > 0.1);
    
    if (nonZeroAllocations.length === 0) {
        chartContainer.innerHTML = `<p style="text-align: center; color: var(--text-secondary);">${t('noPositions')}</p>`;
        return;
    }
    
    const proportionalBar = document.createElement('div');
    proportionalBar.className = 'proportional-bar';
    
    nonZeroAllocations.forEach(item => {
        const segment = document.createElement('div');
        segment.className = `bar-segment ${item.allocation >= 0 ? 'positive' : 'negative'}`;
        segment.style.width = `${Math.abs(item.percentage)}%`;
        segment.title = `${tCommodity(item.commodity)}: ${item.percentage.toFixed(1)}%`;
        
        const label = document.createElement('div');
        label.className = 'segment-label';
        label.innerHTML = `<strong>${tCommodity(item.commodity)}</strong><br>${item.percentage.toFixed(1)}%`;
        segment.appendChild(label);
        
        proportionalBar.appendChild(segment);
    });
    
    chartContainer.appendChild(proportionalBar);
    
    if (!tableContainer) return;
    
    const table = document.createElement('table');
    
    const thead = document.createElement('thead');
    let headerHtml = `
        <tr>
            <th>${t('thCommodity')}</th>
            <th>${t('thSignal')}</th>
            <th>${t('thAllocation')}</th>
            <th>${t('thPosition')}</th>`;
    if (changes) {
        headerHtml += `<th class="change-col" title="${t('allocChangeTooltip')}">${t('allocChange')}</th>`;
    }
    headerHtml += '</tr>';
    thead.innerHTML = headerHtml;
    table.appendChild(thead);
    
    const tbody = document.createElement('tbody');
    
    allocations.forEach(item => {
        const row = document.createElement('tr');
        
        const positionKey = item.allocation > 0 ? 'Long' : item.allocation < 0 ? 'Short' : 'Neutral';
        const positionClass = item.allocation > 0 ? 'positive' : item.allocation < 0 ? 'negative' : 'neutral';
        
        const commodityCell = document.createElement('td');
        commodityCell.textContent = tCommodity(item.commodity);
        row.appendChild(commodityCell);
        
        const signalCell = document.createElement('td');
        signalCell.innerHTML = `<span class="table-number ${getSignalClass(item.signal)}">${item.signal >= 0 ? '+' : ''}${item.signal.toFixed(1)}</span>`;
        row.appendChild(signalCell);
        
        const allocationCell = document.createElement('td');
        allocationCell.innerHTML = `<span class="table-number ${positionClass}">${item.percentage >= 0 ? '+' : ''}${item.percentage.toFixed(1)}%</span>`;
        row.appendChild(allocationCell);
        
        const positionCell = document.createElement('td');
        positionCell.innerHTML = `<span class="table-number ${positionClass}">${tPos(positionKey)}</span>`;
        row.appendChild(positionCell);
        
        if (changes) {
            const changeCell = document.createElement('td');
            changeCell.className = 'change-col';
            const delta = changes[item.commodity] || 0;
            changeCell.innerHTML = `<span class="table-number ${getSignalClass(delta)}">${delta >= 0 ? '+' : ''}${delta.toFixed(1)}%</span>`;
            row.appendChild(changeCell);
        }
        
        tbody.appendChild(row);
    });
    table.appendChild(tbody);
    
    tableContainer.innerHTML = '';
    tableContainer.appendChild(table);
}

// Historic overview is shown in the Historical Performance tab.
// Allocation % change vs previous day is shown inline in the allocation table
// when toggled via the `+` button.
function renderHistoryAllocations() {
    const container = document.getElementById('historyAllocations');
    if (container) {
        container.classList.add('hidden');
    }
}

// Calculate long-only portfolio (ignore negative signals)
function calculateLongOnly(signalsToUse = signals) {
    const allocations = [];
    let totalPositive = 0;
    
    // Calculate sum of positive signals
    COMMODITIES.forEach(commodity => {
        const signal = signalsToUse[commodity];
        if (signal > 0) {
            totalPositive += signal;
        }
    });
    
    // Calculate allocations
    COMMODITIES.forEach(commodity => {
        const signal = signalsToUse[commodity];
        const allocation = signal > 0 ? (signal / totalPositive) : 0;
        
        allocations.push({
            commodity,
            signal,
            allocation,
            percentage: allocation * 100
        });
    });
    
    return allocations.filter(a => a.allocation !== 0).sort((a, b) => COMMODITIES.indexOf(a.commodity) - COMMODITIES.indexOf(b.commodity));
}

// Calculate long/short portfolio (use all signals)
function calculateLongShort(signalsToUse = signals) {
    const allocations = [];
    let totalAbsolute = 0;
    
    // Calculate sum of absolute signals
    COMMODITIES.forEach(commodity => {
        const signal = signalsToUse[commodity];
        totalAbsolute += Math.abs(signal);
    });
    
    // Calculate allocations
    COMMODITIES.forEach(commodity => {
        const signal = signalsToUse[commodity];
        const allocation = totalAbsolute > 0 ? (signal / totalAbsolute) : 0;
        
        allocations.push({
            commodity,
            signal,
            allocation,
            percentage: allocation * 100
        });
    });
    
    return allocations.filter(a => a.allocation !== 0).sort((a, b) => COMMODITIES.indexOf(a.commodity) - COMMODITIES.indexOf(b.commodity));
}

function activateTab(targetTab) {
    const tabBtns = document.querySelectorAll('.tab-btn');
    const tabContents = document.querySelectorAll('.tab-content');
    const panel = document.getElementById(`${targetTab}Tab`);
    if (!panel) return;

    tabBtns.forEach(b => {
        b.classList.toggle('active', b.dataset.tab === targetTab);
    });
    tabContents.forEach(c => c.classList.remove('active'));
    panel.classList.add('active');

    setupRiskModelBar();

    if (targetTab === 'history') {
        ensureHistoryLoaded();
        setTimeout(drawPerformanceChart, 50);
    }
}

// Setup tab navigation
function setupTabNavigation() {
    const tabBtns = document.querySelectorAll('.tab-btn');

    tabBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            if (btn.dataset.tab === 'funds' && !requestFundsTab()) return;
            activateTab(btn.dataset.tab);
            history.replaceState(null, '', `#${btn.dataset.tab}`);
            // Retry the fetch if the tab is opened unlocked but init's
            // loadFundTop10() failed or had not completed (no-op when locked).
            if (btn.dataset.tab === 'funds' && fundsUnlocked && !fundTop10Data) loadFundTop10();
        });
    });

    const hashTab = window.location.hash.replace('#', '');
    if (hashTab === 'funds' && !requestFundsTab()) {
        // Locked: show the prompt, but don't leave a #funds URL behind while
        // the portfolio tab is the one actually on screen.
        history.replaceState(null, '', '#portfolio');
    } else if (hashTab && document.getElementById(`${hashTab}Tab`)) {
        activateTab(hashTab);
    }
}

function setupAboutModelPage() {
}

// Initialize historical performance tab
function ensureHistoryLoaded() {
    if (historyLoaded) return Promise.resolve();
    if (historyLoading) return historyLoading;
    historyLoading = initializeHistoricalPerformance().finally(() => {
        historyLoading = null;
    });
    return historyLoading;
}

async function initializeHistoricalPerformance() {
    try {
        await loadHistoricalData();
        historyLoaded = true;
        renderHistoryTable();
        renderPerformanceStats();
        setTimeout(drawPerformanceChart, 100);
    } catch (e) {
        console.error('initializeHistoricalPerformance error:', e);
    }
}

async function loadHistoricalData() {
    try {
        const resp = await fetch('/daily_predictions.json');
        if (!resp.ok) {
            historicalData = [];
            historicalDataExperimental = [];
            return;
        }
        const data = await resp.json();
        if (!data.entries || data.entries.length === 0) {
            historicalData = [];
            historicalDataExperimental = [];
            return;
        }
        historicalData = data.entries.map(e => ({
            date: e.date,
            predictions: e.predictions_high_risk,
            actuals: e.actuals,
        }));

        // Experimental model: daily scaled signals live in a separate file,
        // actuals come from the main series (they are price moves, model-independent)
        const actualsByDate = {};
        data.entries.forEach(e => { actualsByDate[e.date] = e.actuals || null; });
        try {
            const expResp = await fetch('/experimental_daily_signals.json?v=' + Date.now());
            if (expResp.ok) {
                const expData = await expResp.json();
                historicalDataExperimental = expData.entries.map(e => ({
                    date: e.date,
                    predictions: e.signal,
                    actuals: actualsByDate[e.date] || null,
                }));
            } else {
                historicalDataExperimental = [];
            }
        } catch (e) {
            console.warn('Failed to load experimental daily signals:', e);
            historicalDataExperimental = [];
        }
    } catch (e) {
        console.warn('Failed to load historical data:', e);
        const fallback = [
            { date: '2026-04-01', predictions: { 'Gold': 0.5, 'Silver': 0.3, 'Copper': -0.2, 'Sugar': 0, 'Oil Brent': 0.4, 'Natural Gas': -0.3, 'Cotton': 0.1, 'Coffee': 0, 'Cocoa': -0.1, 'Aluminium': 0.2 }, actuals: { 'Gold': 1.2, 'Silver': 0.8, 'Copper': -0.5, 'Sugar': -0.1, 'Oil Brent': 0.9, 'Natural Gas': 0.3, 'Cotton': 0.2, 'Coffee': -0.2, 'Cocoa': -0.3, 'Aluminium': 0.4 } },
            { date: '2026-04-02', predictions: { 'Gold': 0.7, 'Silver': 0.4, 'Copper': 0.2, 'Sugar': -0.1, 'Oil Brent': 0.6, 'Natural Gas': -0.5, 'Cotton': 0, 'Coffee': 0.3, 'Cocoa': 0.1, 'Aluminium': -0.2 }, actuals: { 'Gold': 0.5, 'Silver': 0.3, 'Copper': 0.4, 'Sugar': 0.2, 'Oil Brent': 0.7, 'Natural Gas': -0.8, 'Cotton': 0.1, 'Coffee': 0.5, 'Cocoa': 0.2, 'Aluminium': -0.3 } },
            { date: '2026-04-03', predictions: { 'Gold': 0.8, 'Silver': 0.6, 'Copper': -0.4, 'Sugar': 0, 'Oil Brent': 0, 'Natural Gas': 0, 'Cotton': 0, 'Coffee': 0, 'Cocoa': 0, 'Aluminium': 0 }, actuals: { 'Gold': 1.5, 'Silver': 0.9, 'Copper': -0.6, 'Sugar': 0, 'Oil Brent': 0, 'Natural Gas': 0, 'Cotton': 0, 'Coffee': 0, 'Cocoa': 0, 'Aluminium': 0 } },
            { date: '2026-04-04', predictions: { 'Gold': 0.6, 'Silver': 0.5, 'Copper': -0.3, 'Sugar': 0.2, 'Oil Brent': -0.4, 'Natural Gas': 0.3, 'Cotton': 0, 'Coffee': -0.2, 'Cocoa': 0.4, 'Aluminium': 0.1 }, actuals: null },
        ];
        historicalData = fallback;
        historicalDataExperimental = [];
    }
}

// Group entries by year then month (newest first)
function groupEntriesByYearMonth(entries) {
    const groups = {};
    entries.forEach(e => {
        const d = new Date(e.date);
        const y = d.getFullYear();
        const m = d.getMonth();
        if (!groups[y]) groups[y] = {};
        if (!groups[y][m]) groups[y][m] = [];
        groups[y][m].push(e);
    });
    // Sort years descending
    const years = Object.keys(groups).map(Number).sort((a, b) => b - a);
    const result = [];
    for (const y of years) {
        const months = Object.keys(groups[y]).map(Number).sort((a, b) => b - a);
        const monthList = [];
        for (const m of months) {
            groups[y][m].sort((a, b) => b.date.localeCompare(a.date));
            monthList.push({ month: m, entries: groups[y][m] });
        }
        result.push({ year: y, months: monthList });
    }
    return result;
}

// Compute accuracy for a set of entries (flat/no-trend predictions excluded)
function computeAccuracy(entries, longOnly = longOnlyMode) {
    let total = 0, correct = 0;
    entries.forEach(entry => {
        if (!entry.actuals) return;
        COMMODITIES.forEach(c => {
            const pred = entry.predictions[c] || 0;
            const act = entry.actuals[c];
            if (act == null) return;
            if (pred === 0) return; // skip flat predictions
            if (longOnly && pred < 0) return; // long-only ignores short signals
            total++;
            if (Math.sign(pred) === Math.sign(act)) {
                correct++;
            }
        });
    });
    return total > 0 ? { total, correct, pct: (correct / total * 100) } : { total: 0, correct: 0, pct: 0 };
}

function getFilteredHistoricalData(data) {
    const src = data || historicalData;
    if (!src || src.length === 0) return [];
    const sorted = [...src].sort((a, b) => a.date.localeCompare(b.date));
    const newestDate = new Date(sorted[sorted.length - 1].date);
    const yearsToShow = 5;
    const cutoffDate = new Date(newestDate);
    cutoffDate.setFullYear(cutoffDate.getFullYear() - yearsToShow);
    return src.filter(e => new Date(e.date) >= cutoffDate);
}

// Build the day-by-day strip table for one month (called lazily on expansion)
function buildMonthStrip(monthGroup, longOnly = longOnlyMode) {
    const stripWrapper = document.createElement('div');
    stripWrapper.className = 'hist-strip-wrapper';

    const table = document.createElement('table');
    table.className = 'hist-strip-table';

    // Header row
    const thead = document.createElement('thead');
    const headerRow = document.createElement('tr');
    const dateTh = document.createElement('th');
    dateTh.className = 'hist-strip-date';
    dateTh.textContent = t('thDate');
    headerRow.appendChild(dateTh);
    COMMODITIES.forEach(c => {
        const th = document.createElement('th');
        th.textContent = tCommodity(c);
        headerRow.appendChild(th);
    });
    thead.appendChild(headerRow);
    table.appendChild(thead);

    // Body rows
    const tbody = document.createElement('tbody');
    monthGroup.entries.forEach(entry => {
        const row = document.createElement('tr');

        const dateCell = document.createElement('td');
        dateCell.className = 'hist-strip-date-cell';
        const d = (() => { const x = new Date(entry.date); const w = x.getDay(); if (w === 5) x.setDate(x.getDate() + 3); else if (w === 6) x.setDate(x.getDate() + 2); else x.setDate(x.getDate() + 1); return x; })();
        dateCell.innerHTML = `
            <span class="strip-date-dow">${d.toLocaleDateString('en-US', { weekday: 'short' })}</span>
            <span class="strip-date-num">${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>
        `;
        row.appendChild(dateCell);

        COMMODITIES.forEach(c => {
            const cell = document.createElement('td');
            const rawPrediction = entry.predictions[c] || 0;
            const ignoredShort = longOnly && rawPrediction < 0;
            const prediction = ignoredShort ? 0 : rawPrediction;
            const actual = entry.actuals != null ? entry.actuals[c] : null;
            const predStr = `${prediction >= 0 ? '+' : ''}${prediction.toFixed(2)}`;

            if (ignoredShort) {
                cell.className = 'strip-cell strip-zero';
                const actStr = actual != null ? `${actual >= 0 ? '+' : ''}${actual.toFixed(2)}%` : '';
                cell.innerHTML = `
                    <span class="strip-arrow">–</span>
                    <span class="strip-pred">–</span>
                    ${actual != null ? `<span class="strip-act">${actStr}</span>` : ''}
                `;
            } else if (prediction === 0 && (actual === null || actual === undefined)) {
                cell.className = 'strip-cell strip-na';
                cell.innerHTML = `<span class="strip-pred">0.00</span>`;
            } else if (prediction === 0) {
                cell.className = 'strip-cell strip-zero';
                const actStr = actual != null ? `${actual >= 0 ? '+' : ''}${actual.toFixed(2)}%` : '';
                cell.innerHTML = `
                    <span class="strip-arrow">−</span>
                    <span class="strip-pred">0.00</span>
                    ${actual != null ? `<span class="strip-act">${actStr}</span>` : ''}
                `;
            } else if (actual === null || actual === undefined) {
                cell.className = 'strip-cell strip-pending';
                cell.innerHTML = `
                    <span class="strip-arrow">→</span>
                    <span class="strip-pred">${predStr}</span>
                    <span class="strip-act">⏳</span>
                `;
            } else {
                const predDir = Math.sign(prediction);
                const actDir = Math.sign(actual);
                const isCorrect = predDir === actDir || (predDir === 0 && actDir === 0);
                cell.className = `strip-cell ${isCorrect ? 'strip-correct' : 'strip-incorrect'}`;
                const arrow = prediction >= 0 ? '▲' : '▼';
                const actStr = `${actual >= 0 ? '+' : ''}${actual.toFixed(2)}%`;
                cell.innerHTML = `
                    <span class="strip-arrow">${arrow}</span>
                    <span class="strip-pred">${predStr}</span>
                    <span class="strip-act">${actStr}</span>
                `;
            }
            row.appendChild(cell);
        });

        tbody.appendChild(row);
    });
    table.appendChild(tbody);
    stripWrapper.appendChild(table);
    return stripWrapper;
}

// Render the historical performance table with year→month accordion
function renderHistoryTable() {
    if (!historyLoaded) return;
    const container = document.querySelector('.history-table-container');
    if (!container) return;

    const activeData = getActiveHistoricalData();

    container.innerHTML = '';

    if (!activeData || activeData.length === 0) {
        container.innerHTML = `<div class="history-empty">${t('noHistoryData')}</div>`;
        return;
    }

    const filteredData = getFilteredHistoricalData(activeData);
    const grouped = groupEntriesByYearMonth(filteredData);

    const accordion = document.createElement('div');
    accordion.className = 'history-accordion';

    grouped.forEach((yearGroup) => {
        const yearDiv = document.createElement('div');
        yearDiv.className = 'history-year';

        const yearAcc = computeAccuracy(
            yearGroup.months.reduce((acc, m) => acc.concat(m.entries), []),
            longOnlyMode
        );
        const yearHeader = document.createElement('div');
        yearHeader.className = 'history-year-header';
        yearHeader.innerHTML = `
            <span class="accordion-chevron">▶</span>
            <span class="accordion-label">${yearGroup.year}</span>
            <span class="accordion-stats">(${yearAcc.total} entries, ${yearAcc.pct.toFixed(1)}% accuracy)</span>
        `;

        const monthContainer = document.createElement('div');
        monthContainer.className = 'history-month-container';

        yearGroup.months.forEach((monthGroup) => {
            const monthDiv = document.createElement('div');
            monthDiv.className = 'history-month';

            const monthAcc = computeAccuracy(monthGroup.entries, longOnlyMode);
            const monthName = new Date(yearGroup.year, monthGroup.month).toLocaleDateString(
                window.I18n && I18n.getLang() === 'sv' ? 'sv-SE' : 'en-US',
                { month: 'long' }
            );
            const monthHeader = document.createElement('div');
            monthHeader.className = 'history-month-header';
            monthHeader.innerHTML = `
                <span class="accordion-chevron">▶</span>
                <span class="accordion-label">${monthName}</span>
                <span class="accordion-stats">(${monthAcc.total} entries, ${monthAcc.pct.toFixed(1)}% accuracy)</span>
            `;

            const dayContainer = document.createElement('div');
            dayContainer.className = 'history-day-container';

            // The strip table is expensive (dozens of rows × 11 columns), so it
            // is only built the first time its month is expanded.
            let stripBuilt = false;
            const ensureStripBuilt = () => {
                if (stripBuilt) return;
                stripBuilt = true;
                dayContainer.appendChild(buildMonthStrip(monthGroup, longOnlyMode));
            };

            // Accordion expand/collapse
            const now = new Date();
            const isCurrentMonth = yearGroup.year === now.getFullYear() && monthGroup.month === now.getMonth();

            if (isCurrentMonth) {
                ensureStripBuilt();
                monthHeader.classList.add('expanded');
                dayContainer.classList.add('expanded');
                monthHeader.querySelector('.accordion-chevron').textContent = '▼';
            }

            monthDiv.appendChild(monthHeader);
            monthDiv.appendChild(dayContainer);
            monthContainer.appendChild(monthDiv);

            monthHeader.addEventListener('click', () => {
                ensureStripBuilt();
                const isExpanded = dayContainer.classList.contains('expanded');
                dayContainer.classList.toggle('expanded');
                monthHeader.classList.toggle('expanded');
                monthHeader.querySelector('.accordion-chevron').textContent = isExpanded ? '▶' : '▼';
            });
        });

        yearDiv.appendChild(yearHeader);
        yearDiv.appendChild(monthContainer);
        accordion.appendChild(yearDiv);

        const now = new Date();
        const isCurrentYear = yearGroup.year === now.getFullYear();

        if (isCurrentYear) {
            yearHeader.classList.add('expanded');
            monthContainer.classList.add('expanded');
            yearHeader.querySelector('.accordion-chevron').textContent = '▼';
        }

        yearHeader.addEventListener('click', () => {
            const isExpanded = monthContainer.classList.contains('expanded');
            monthContainer.classList.toggle('expanded');
            yearHeader.classList.toggle('expanded');
            yearHeader.querySelector('.accordion-chevron').textContent = isExpanded ? '▶' : '▼';
        });
    });

    container.appendChild(accordion);
}

function renderPerformanceStats() {
    if (!historyLoaded) return;
    const container = document.getElementById('performanceStats');
    container.innerHTML = '';

    // This summary always describes the Lågriskmodell (original risk model). The
    // Högriskmodell has its own block below, so switching risk model must not
    // change these numbers.
    const activeData = historicalData;
    // Live statistics (date >= LIVE_DATE)
    let liveTotalPredictions = 0;
    let liveCorrectPredictions = 0;
    const liveDatesWithActuals = new Set();
    
    activeData.forEach(entry => {
        if (entry.date < LIVE_DATE) return;
        if (!entry.actuals) return;
        
        COMMODITIES.forEach(commodity => {
            const prediction = entry.predictions[commodity] || 0;
            // Long-only mode ignores short signals entirely, matching the
            // allocation toggle on the portfolio tab.
            const isActive = longOnlyMode ? prediction > 0 : prediction !== 0;
            if (!isActive) return;
            const actual = entry.actuals[commodity];
            if (actual == null) return;
            
            liveTotalPredictions++;
            liveDatesWithActuals.add(entry.date);
            if (Math.sign(prediction) === Math.sign(actual)) {
                liveCorrectPredictions++;
            }
        });
    });
    
    const liveAccuracy = liveTotalPredictions > 0 ? (liveCorrectPredictions / liveTotalPredictions * 100) : 0;
    const liveDaysCount = liveDatesWithActuals.size;
    
    // Row 1: Live stats
    const liveValue = liveTotalPredictions > 0 ? `${liveAccuracy.toFixed(1)}%` : '-';
    const liveClass = liveTotalPredictions > 0 ? (liveAccuracy >= 50 ? 'success' : 'danger') : '';
    const liveCard = createStatCard(t('liveAccuracy'), liveValue, liveClass, liveTotalPredictions > 0 ? liveAccuracy : null);
    liveCard.querySelector('.stat-label').title = t('liveAccuracyHint');
    container.appendChild(liveCard);
    
    // Card 2: Live portfolio value from portfolio_value.json
    const liveValCard = createStatCard(t('livePortfolioValue', { date: LIVE_DATE }), '...', '', null, t('livePortfolioValueHint', { date: LIVE_DATE }));
    liveValCard.id = 'livePortfolioValueCard';
    container.appendChild(liveValCard);

    // Card 3 (middle): annualized return implied by the live portfolio value
    const annRetCard = createStatCard(t('liveAnnualizedReturn'), '...', '', null, t('liveAnnualizedReturnHint'));
    container.appendChild(annRetCard);

    const requestedLongOnly = longOnlyMode;
    (async () => {
        try {
            const resp = await fetch('/portfolio_value.json?v=' + Date.now());
            if (resp.ok) {
                const pv = await resp.json();
                // A fast toggle can resolve an older request last; drop stale renders.
                if (requestedLongOnly !== longOnlyMode) return;
                // Prefer the pipeline-rebased curve (vol sizing + courtage, same
                // methodology as the backtest table); fall back to the derived
                // curve for older publications.
                const pipelineCurve = requestedLongOnly
                    ? pv.long_only_pipeline
                    : pv.long_short_pipeline;
                const curve = pipelineCurve
                    || (requestedLongOnly && pv.long_only ? pv.long_only : pv);
                const val = curve.latest_value;
                const cssClass = val >= 100 ? 'success' : 'danger';
                liveValCard.querySelector('.stat-value').textContent = val.toFixed(2);
                liveValCard.querySelector('.stat-value').className = `stat-value ${cssClass}`;
                liveValCard._numericTarget = val;

                // Annualise over the curve's own day count, not the daily
                // prediction count, so the implied annual return matches the curve.
                const curveDays = (Array.isArray(curve.dates) && curve.dates.length > 0)
                    ? curve.dates.length
                    : liveDaysCount;
                if (curveDays > 0 && val > 0) {
                    const annPct = (Math.pow(val / 100, 252 / curveDays) - 1) * 100;
                    const annStr = `${annPct >= 0 ? '+' : ''}${annPct.toFixed(1)}%`;
                    const annClass = annPct >= 0 ? 'success' : 'danger';
                    annRetCard.querySelector('.stat-value').textContent = annStr;
                    annRetCard.querySelector('.stat-value').className = `stat-value ${annClass}`;
                } else {
                    annRetCard.querySelector('.stat-value').textContent = '—';
                }
            }
        } catch (e) {
            console.warn('Failed to load portfolio_value.json:', e);
        }
    })();
    
    // Card 4: Days since Live
    const daysCard = createStatCard(t('liveDaysSinceLive'), liveDaysCount.toString(), '', liveDaysCount, t('liveDaysSinceLiveHint'));
    container.appendChild(daysCard);
    
    // Card 5: Total Predictions
    const totalCard = createStatCard(t('totalPredictions'), liveTotalPredictions.toString(), '', liveTotalPredictions, t('livePredictionsHint'));
    container.appendChild(totalCard);

    drawPerformanceChart();
    loadExperimentalData();
}

// Load experimental model data and render its stats
async function loadExperimentalData() {
    const container = document.getElementById('experimentalStats');
    if (!container) return;

    const requestedLongOnly = longOnlyMode;
    try {
        const [eqResp, liveResp] = await Promise.all([
            fetch('/experimental_equity_curve.json?v=' + Date.now()),
            fetch('/experimental_live.json?v=' + Date.now()),
        ]);

        if (eqResp.ok) {
            experimentalEquityCurveData = await eqResp.json();
        }

        if (!liveResp.ok) return;
        const liveData = await liveResp.json();
        // A fast toggle can resolve an older request last; drop stale renders.
        if (requestedLongOnly !== longOnlyMode) return;
        const live = (requestedLongOnly && liveData.long_only)
            ? liveData.long_only
            : liveData;

        container.innerHTML = '';

        const accVal = live.live_total_predictions > 0 ? live.live_accuracy.toFixed(1) + '%' : '-';
        const accClass = live.live_accuracy >= 50 ? 'success' : 'danger';
        const         accCard = createStatCard(t('experimentalAccuracy'), accVal, accClass, live.live_total_predictions > 0 ? live.live_accuracy : null);
        container.appendChild(accCard);

        const pvCard = createStatCard(t('experimentalPortfolioValue', { date: EXPERIMENTAL_LIVE_DATE }), live.live_portfolio_value.toFixed(2), live.live_portfolio_value >= 100 ? 'success' : 'danger', null, t('experimentalPortfolioValueHint', { date: EXPERIMENTAL_LIVE_DATE }));
        pvCard.id = 'expPortfolioValueCard';
        container.appendChild(pvCard);

        const annPct = live.live_annualized_return_pct;
        const annStr = annPct != null ? `${annPct >= 0 ? '+' : ''}${annPct.toFixed(1)}%` : '—';
        const annClass = annPct >= 0 ? 'success' : 'danger';
        const annCard = createStatCard(t('experimentalAnnualizedReturn'), annStr, annClass, null);
        container.appendChild(annCard);

        const daysCard = createStatCard(t('experimentalDaysSinceLive'), String(live.live_days), '', live.live_days);
        container.appendChild(daysCard);

        const totalCard = createStatCard(t('experimentalTotalPredictions'), String(live.live_total_predictions), '', live.live_total_predictions);
        container.appendChild(totalCard);

        if (live.live_total_predictions > 0) {
            drawPerformanceChart();
        }
    } catch (e) {
        console.warn('Failed to load experimental model data:', e);
        container.innerHTML = `<p class="no-stock">${t('modelNotAvailable')}</p>`;
    }
}

// Create a stat card element with optional counter animation
function createStatCard(label, displayValue, valueClass, numericTarget, tooltip) {
    const card = document.createElement('div');
    card.className = 'stat-card';
    if (tooltip) card.title = tooltip;
    
    const labelDiv = document.createElement('div');
    labelDiv.className = 'stat-label';
    labelDiv.textContent = label;
    
    const valueDiv = document.createElement('div');
    valueDiv.className = `stat-value ${valueClass}`;
    valueDiv.textContent = displayValue;
    
    card.appendChild(labelDiv);
    card.appendChild(valueDiv);

    // Animate numeric values counting up
    if (numericTarget !== undefined && numericTarget !== null) {
        const isPercent = typeof displayValue === 'string' && displayValue.includes('%');
        const isSigned = typeof displayValue === 'string' && (displayValue.startsWith('+') || displayValue.startsWith('-'));
        const startVal = 0;
        const endVal = numericTarget;
        const duration = 600;
        const startTime = performance.now();

        // Parse the display format
        let prefix = '';
        let suffix = '';
        let decimals = 1;
        if (isPercent) {
            suffix = '%';
            decimals = 1;
        } else if (Number.isInteger(endVal)) {
            decimals = 0;
        } else {
            decimals = 2;
        }

        function animate(now) {
            const elapsed = now - startTime;
            const progress = Math.min(elapsed / duration, 1);
            const eased = 1 - Math.pow(1 - progress, 3);
            const current = startVal + (endVal - startVal) * eased;
            const formatted = (isSigned && current >= 0 ? '+' : '') + current.toFixed(decimals) + suffix;
            valueDiv.textContent = formatted;
            if (progress < 1) {
                requestAnimationFrame(animate);
            } else {
                valueDiv.textContent = displayValue;
            }
        }
        requestAnimationFrame(animate);
    }
    
    return card;
}

// Draw portfolio performance line chart with all four model combinations:
// Lågrisk/Högrisk × Lång & kort/Endast lång. The selected combination (risk
// model toggle + allocation mode toggle) is drawn highlighted; the other
// three stay visible for comparison.
function drawPerformanceChart() {
    const canvas = document.getElementById('performanceChart');
    if (!canvas) return;

    const isDark = document.body.classList.contains('dark');
    const textColor = isDark ? '#94a3b8' : '#64748b';
    const gridColor = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)';
    const LOW_RISK_COLOR = '#4682B4';
    const LOW_RISK_LONG_COLOR = '#0ea5e9';
    const HIGH_RISK_COLOR = '#22c55e';
    const HIGH_RISK_LONG_COLOR = '#f59e0b';
    const zeroLineColor = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.08)';

    const parentStyle = getComputedStyle(canvas.parentElement);
    const parentPad = (parseFloat(parentStyle.paddingLeft) || 0) + (parseFloat(parentStyle.paddingRight) || 0);
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = rect.width - parentPad;
    const h = 300;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';

    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);

    if (!equityCurveData || !equityCurveData.dates || equityCurveData.dates.length === 0) {
        ctx.fillStyle = textColor;
        ctx.font = '14px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(t('noHistoryData'), w / 2, h / 2);
        return;
    }

    const dates = equityCurveData.dates;
    const curveForDates = (arr) => (
        Array.isArray(arr) && arr.length === dates.length ? arr : null
    );
    const lowRiskShort = curveForDates(equityCurveData.high_risk) || [];
    const lowRiskLong = curveForDates(equityCurveData.long_only) || lowRiskShort;
    const expData = experimentalEquityCurveData || {};
    const expShort = curveForDates(expData.values) || [];
    const expLong = curveForDates(expData.long_only && expData.long_only.values) || expShort;

    const isSv = window.I18n && I18n.getLang() === 'sv';
    const riskLowLabel = window.I18n ? I18n.t('riskModelLow') : (isSv ? 'Lågriskmodell' : 'Low risk model');
    const riskHighLabel = window.I18n ? I18n.t('riskModelHigh') : (isSv ? 'Högriskmodell' : 'High risk model');
    const longShortLabel = window.I18n ? I18n.t('allocModeLongShort') : (isSv ? 'Lång & kort' : 'Long & Short');
    const longOnlyLabel = window.I18n ? I18n.t('allocModeLongOnly') : (isSv ? 'Endast lång' : 'Long Only');

    const SERIES = [
        { key: 'low_short', label: riskLowLabel + ' – ' + longShortLabel,
          color: LOW_RISK_COLOR, data: lowRiskShort,
          active: currentRiskModel !== 'exp' && !longOnlyMode },
        { key: 'low_long', label: riskLowLabel + ' – ' + longOnlyLabel,
          color: LOW_RISK_LONG_COLOR, data: lowRiskLong,
          active: currentRiskModel !== 'exp' && longOnlyMode },
        { key: 'exp_short', label: riskHighLabel + ' – ' + longShortLabel,
          color: HIGH_RISK_COLOR, data: expShort,
          active: currentRiskModel === 'exp' && !longOnlyMode },
        { key: 'exp_long', label: riskHighLabel + ' – ' + longOnlyLabel,
          color: HIGH_RISK_LONG_COLOR, data: expLong,
          active: currentRiskModel === 'exp' && longOnlyMode },
    ].filter(s => s.data.some(v => v != null && isFinite(v)));

    if (SERIES.length === 0) {
        ctx.fillStyle = textColor;
        ctx.font = '14px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(t('noHistoryData'), w / 2, h / 2);
        return;
    }

    // Active curves kept for the hover tooltip/_chartState/back-compat.
    const lowRisk = longOnlyMode ? lowRiskLong : lowRiskShort;
    const expValues = longOnlyMode ? expLong : expShort;
    const hasExpSeries = SERIES.some(s => s.key === 'exp_short' || s.key === 'exp_long');

    const isNarrow = w < 500;
    const pad = isNarrow
        ? { top: 30, bottom: 56, left: 44, right: 14 }
        : { top: 30, bottom: 64, left: 55, right: 30 };
    const chartW = w - pad.left - pad.right;
    const chartH = h - pad.top - pad.bottom;

    let minVal = Infinity;
    let maxVal = -Infinity;
    SERIES.forEach(s => s.data.forEach(v => {
        if (v == null || !isFinite(v)) return;
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
    }));
    if (!isFinite(minVal) || !isFinite(maxVal)) {
        minVal = 100;
        maxVal = 100;
    }
    const range = maxVal - minVal || 1;
    const yPadding = range * 0.1;
    const yMin = minVal - yPadding;
    const yMax = maxVal + yPadding;
    const yRange = yMax - yMin || 1;

    const xScale = (i) => pad.left + (i / (dates.length - 1)) * chartW;
    const yScale = (v) => pad.top + chartH - ((v - yMin) / yRange) * chartH;

    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    const gridCount = 5;
    for (let i = 0; i <= gridCount; i++) {
        const y = pad.top + (i / gridCount) * chartH;
        ctx.beginPath();
        ctx.moveTo(pad.left, y);
        ctx.lineTo(w - pad.right, y);
        ctx.stroke();

        const val = yMax - (i / gridCount) * yRange;
        ctx.fillStyle = textColor;
        ctx.font = '11px system-ui, sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText(val.toFixed(1), pad.left - 8, y + 4);
    }

    const yHundred = yScale(100);
    ctx.strokeStyle = zeroLineColor;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(pad.left, yHundred);
    ctx.lineTo(w - pad.right, yHundred);
    ctx.stroke();
    ctx.setLineDash([]);

    // "Start = 100" label above the dotted line, just before the last x-value
    const startLabelX = xScale(dates.length - 2);
    const startLabelY = yHundred - 8;
    ctx.save();
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(t('startEqual100'), startLabelX, startLabelY);
    ctx.restore();

    // Vertical dashed line for "Went live" date (Lågriskmodell)
    const liveIdx = dates.indexOf(LIVE_DATE);
    let liveX = null;
    if (liveIdx !== -1) {
        liveX = xScale(liveIdx);
        ctx.save();
        ctx.strokeStyle = textColor;
        ctx.globalAlpha = 0.6;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(liveX, pad.top);
        ctx.lineTo(liveX, pad.top + chartH);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        ctx.restore();
    }

    // Experimental model went live — dark green dashed line
    let expLiveX = null;
    if (hasExpSeries) {
        const expLiveIdx = dates.indexOf(EXPERIMENTAL_LIVE_DATE);
        if (expLiveIdx !== -1) {
            expLiveX = xScale(expLiveIdx);
            ctx.save();
            ctx.strokeStyle = '#166534';
            ctx.globalAlpha = 0.9;
            ctx.lineWidth = 1.5;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(expLiveX, pad.top);
            ctx.lineTo(expLiveX, pad.top + chartH);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.globalAlpha = 1;
            ctx.restore();
        }
    }

    // Year-boundary vertical lines with annual return
    function nearestIdx(datesArr, targetDate) {
        const t = new Date(targetDate).getTime();
        let best = -1, bestDiff = Infinity;
        for (let i = 0; i < datesArr.length; i++) {
            const diff = Math.abs(new Date(datesArr[i]).getTime() - t);
            if (diff < bestDiff) { bestDiff = diff; best = i; }
        }
        return bestDiff < 86400000 * 14 ? best : -1;
    }
    const YEAR_BOUNDARY_DATES = ['2022-02-22', '2023-02-22', '2024-02-22', '2025-02-22', '2026-02-22'];
    const activeSeries = SERIES.find(s => s.active) || SERIES[0];
    const activeCurveRet = activeSeries.data;
    const dataStartIdx = 0;
    const yearRetLabels = [];
    YEAR_BOUNDARY_DATES.forEach((bd, bi) => {
        const boundaryIdx = nearestIdx(dates, bd);
        if (boundaryIdx === -1) return;
        const prevDate = bi === 0 ? dates[dataStartIdx] : YEAR_BOUNDARY_DATES[bi - 1];
        const prevIdx = bi === 0 ? dataStartIdx : nearestIdx(dates, prevDate);
        if (prevIdx === -1) return;
        const curVal = activeCurveRet[boundaryIdx];
        const prevVal = activeCurveRet[prevIdx];
        if (curVal == null || prevVal == null || prevVal === 0) return;
        const annRet = ((curVal / prevVal) - 1) * 100;
        const bx = xScale(boundaryIdx);
        yearRetLabels.push({ x: bx, ret: annRet, date: bd });
        ctx.save();
        ctx.strokeStyle = textColor;
        ctx.globalAlpha = 0.3;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(bx, pad.top);
        ctx.lineTo(bx, pad.top + chartH);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        ctx.fillStyle = textColor;
        ctx.font = 'bold 10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        const retLabel = `${annRet >= 0 ? '+' : ''}${annRet.toFixed(1)}%`;
        ctx.fillText(retLabel, bx, pad.top - 4);
        ctx.restore();
    });

    ctx.textAlign = 'right';
    ctx.font = '10px system-ui, sans-serif';
    ctx.fillStyle = textColor;
    const maxLabels = 9;
    const xLabelCount = Math.min(dates.length, maxLabels);
    const xStep = xLabelCount > 1
        ? Math.max(1, Math.floor((dates.length - 1) / (xLabelCount - 1)))
        : 1;
    for (let i = 0; i < dates.length; i += xStep) {
        const x = xScale(i);
        const label = dates[i];
        ctx.save();
        ctx.translate(x, h - pad.bottom + 14);
        ctx.rotate(-Math.PI / 4);
        ctx.fillText(label, 0, 0);
        ctx.restore();
    }

    function drawCurve(data, color, { alpha = 1, width = 2.5, dash = null } = {}) {
        const points = [];
        for (let i = 0; i < data.length; i++) {
            const v = data[i];
            if (v == null || !isFinite(v)) continue;
            points.push({ x: xScale(i), y: yScale(v) });
        }
        if (points.length < 2) return;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);
        for (let i = 1; i < points.length - 1; i++) {
            const xc = (points[i].x + points[i + 1].x) / 2;
            const yc = (points[i].y + points[i + 1].y) / 2;
            ctx.quadraticCurveTo(points[i].x, points[i].y, xc, yc);
        }
        ctx.lineTo(points[points.length - 1].x, points[points.length - 1].y);
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        if (dash) ctx.setLineDash(dash);
        ctx.stroke();
        ctx.setLineDash([]);

        const last = points[points.length - 1];
        ctx.beginPath();
        ctx.arc(last.x, last.y, 4, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(last.x, last.y, 2, 0, Math.PI * 2);
        ctx.fillStyle = '#fff';
        ctx.fill();
        ctx.restore();
    }

    // Inactive curves first so the active (selected) combination sits on top.
    const drawOrder = [...SERIES].sort((a, b) => Number(a.active) - Number(b.active));
    drawOrder.forEach(s => {
        drawCurve(s.data, s.color, {
            alpha: s.active ? 1 : 0.6,
            width: s.active ? 3 : 2.2,
            dash: s.key.endsWith('_long') ? [7, 4] : null,
        });
    });

    const legendEntries = SERIES.map(s => ({
        label: s.label,
        color: s.color,
        alpha: s.active ? 1 : 0.6,
        dash: s.key.endsWith('_long') ? [7, 4] : null,
    }));

    const legendX = pad.left + 8;
    const legendY = pad.top + 8;
    ctx.font = '12px system-ui, sans-serif';
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = 2.5;

    legendEntries.forEach((entry, idx) => {
        const ly = legendY + idx * 16;
        ctx.save();
        ctx.globalAlpha = entry.alpha;
        ctx.strokeStyle = entry.color;
        if (entry.dash) ctx.setLineDash(entry.dash);
        ctx.beginPath();
        ctx.moveTo(legendX, ly + 6);
        ctx.lineTo(legendX + 20, ly + 6);
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = textColor;
        ctx.textAlign = 'left';
        ctx.fillText(entry.label, legendX + 24, ly + 10);
    });

    ctx.fillStyle = textColor;
    ctx.font = '11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    const yLabel = window.I18n ? I18n.t('cumulativeReturn') : 'Cumulative Return';
    ctx.fillText(yLabel, pad.left + chartW / 2, h - 1);

    // Store chart state for hover
    canvas._chartState = { dates, lowRisk, expValues,
        series: SERIES.map(s => ({
            key: s.key,
            label: s.label,
            color: s.color,
            data: s.data,
            dash: s.key.endsWith('_long') ? [7, 4] : null,
            active: s.active,
        })),
        xScale, yScale, pad, h, w,
        liveX, expLiveX, yearRetLabels };
    setupPerformanceChartHover(canvas);
}

// Performance chart hover tooltip
(function() {
    let tooltip = null;
    let hoverActive = false;

    function initTooltip(canvas) {
        if (!tooltip) {
            tooltip = document.createElement('div');
            tooltip.className = 'chart-tooltip';
            tooltip.style.cssText =
                'position:absolute;pointer-events:none;background:rgba(0,0,0,0.8);color:#fff;'
                + 'font:11px system-ui,sans-serif;padding:6px 10px;border-radius:4px;'
                + 'white-space:nowrap;display:none;z-index:100;';
            canvas.parentElement.style.position = 'relative';
            canvas.parentElement.appendChild(tooltip);
        }
        if (!hoverActive) {
            hoverActive = true;
            canvas.addEventListener('mousemove', onMove);
            canvas.addEventListener('mouseleave', onLeave);
        }
    }

    function onMove(e) {
        const canvas = document.getElementById('performanceChart');
        const state = canvas && canvas._chartState;
        if (!state || !tooltip) return;
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;

        if (mx < state.pad.left || mx > state.w - state.pad.right || my > state.h - state.pad.bottom) {
            tooltip.style.display = 'none';
            return;
        }

        // Check hover near go-live vertical lines
        const liveThreshold = 12;
        if (state.liveX != null && Math.abs(mx - state.liveX) < liveThreshold) {
            tooltip.innerHTML = '<div>' + t('goLiveLabel') + '</div>'
                + '<div style="font-size:10px;color:#94a3b8">' + LIVE_DATE + '</div>';
            tooltip.style.display = 'block';
            tooltip.style.left = Math.min(state.liveX + 12, state.w - 130) + 'px';
            tooltip.style.top = Math.max(0, state.pad.top - 4) + 'px';
            return;
        }
        if (state.expLiveX != null && Math.abs(mx - state.expLiveX) < liveThreshold) {
            tooltip.innerHTML = '<div style="color:#22c55e">' + t('goLiveExpLabel') + '</div>'
                + '<div style="font-size:10px;color:#94a3b8">' + EXPERIMENTAL_LIVE_DATE + '</div>';
            tooltip.style.display = 'block';
            tooltip.style.left = Math.min(state.expLiveX + 12, state.w - 130) + 'px';
            tooltip.style.top = Math.max(0, state.pad.top - 4) + 'px';
            return;
        }

        // Check hover near year-boundary labels (top margin area)
        if (my < state.pad.top + 4) {
            if (state.yearRetLabels) {
                const found = state.yearRetLabels.find(l => Math.abs(l.x - mx) < 20);
                if (found) {
                    const sign = found.ret >= 0 ? '+' : '';
                    tooltip.innerHTML = '<div>' + t('yearReturn') + ': ' + sign + found.ret.toFixed(1) + '%</div>';
                    tooltip.style.display = 'block';
                    tooltip.style.left = Math.min(found.x + 12, state.w - 130) + 'px';
                    tooltip.style.top = '4px';
                    return;
                }
            }
            tooltip.style.display = 'none';
            return;
        }

        let closest = 0;
        let minDist = Infinity;
        for (let i = 0; i < state.dates.length; i++) {
            const d = Math.abs(state.xScale(i) - mx);
            if (d < minDist) {
                minDist = d;
                closest = i;
            }
        }

        const xVal = state.xScale(closest);
        const rows = [];
        let maxDisplay = -Infinity;
        (state.series || []).forEach(s => {
            const v = s.data[closest];
            if (v == null || !isFinite(v)) return;
            if (v > maxDisplay) maxDisplay = v;
            rows.push('<div style="color:' + s.color + '">' + s.label + ': ' + v.toFixed(2) + '</div>');
        });
        if (rows.length === 0) {
            tooltip.style.display = 'none';
            return;
        }
        tooltip.innerHTML = '<div>' + state.dates[closest] + '</div>' + rows.join('');
        tooltip.style.display = 'block';
        tooltip.style.left = Math.min(xVal + 12, state.w - 190) + 'px';
        tooltip.style.top = Math.max(0, state.yScale(maxDisplay) - 8) + 'px';
    }

    function onLeave() {
        if (tooltip) tooltip.style.display = 'none';
    }

    window.setupPerformanceChartHover = initTooltip;
})();

// Format date for display
function formatDate(dateString) {
    const date = new Date(dateString);
    const locale = window.I18n && I18n.getLang() === 'sv' ? 'sv-SE' : 'en-US';
    return date.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' });
}



// Check if date is a US bank holiday (major holidays affecting commodity markets)




// Load and display related stocks
async function loadRelatedStocks() {
    try {
        // Try loading multiplatform data first with cache busting
        const cacheBuster = new Date().getTime();
        let response = await fetch(`/commodity_instruments_multiplatform.json?v=${cacheBuster}`);
        if (!response.ok) {
            // Fallback to old format
            response = await fetch('/commodity_stocks_output.json');
        }
        
        const data = await response.json();
        
        relatedStocksData = data.commodities; // Cache the data
        hideSkeletons();
        displayRelatedStocks(relatedStocksData);
        
        if (data.metadata && data.metadata.analysis_date) {
            console.log('Data updated:', data.metadata.analysis_date);
        }
    } catch (error) {
        console.error('Error loading related stocks:', error);
        hideSkeletons();
        const containers = ['stocksContainer', 'etfsContainer', 'trackersContainer'];
        containers.forEach(id => {
            const container = document.getElementById(id);
            if (container) {
                container.innerHTML = `<p class="no-stock">${t('dataNotAvailable')}</p>`;
            }
        });
    }
}

function displayRelatedStocks(commodities) {
    const container = document.getElementById('unifiedInstrumentsContainer');
    if (!container) return;
    container.innerHTML = '';

    // ── Broker cell renderer ──
    const BROKER_LABELS = { A: 'Avanza', N: 'Nordnet', M: 'Montrose' };
    function renderBrokerCell(brokers) {
        if (!brokers || brokers.length === 0) return '<span class="inst-none">—</span>';
        return brokers.map(b => {
            const cls = b === 'A' ? 'brk-avanza' : b === 'N' ? 'brk-nordnet' : 'brk-montrose';
            return `<span class="brk-pill ${cls}" title="${BROKER_LABELS[b] || b}">${b}</span>`;
        }).join(' ');
    }

    const table = document.createElement('table');
    table.className = 'unified-related-table';

    // ── Header ──
    const thead = document.createElement('thead');
    thead.innerHTML = `
        <tr>
            <th>${t('thCommodity')}</th>
            <th title="${t('thInstrumentsTitle')}">${t('thInstruments')}</th>
            <th>${t('thType')}</th>
            <th title="${t('thCurrencyTitle')}">${t('thCurrency')}</th>
            <th title="${t('thBrokerTitle')}">${t('thBroker')}</th>
            <th title="${t('thCorrTitle')}"><span class="greek-symbol">ρ</span></th>
            <th title="${t('thBetaTitle')}"><span class="greek-symbol">β</span></th>
            <th title="${t('thR2Title')}">${t('thR2')}</th>
        </tr>
    `;
    table.appendChild(thead);

    const tbody = document.createElement('tbody');

    // ── Category config ──
    const categories = [
        { key: 'stocks',   title: t('stocksTitle'),   desc: t('stocksDesc'),   icon: '', cssClass: 'cat-stocks',   typeLabel: 'STK' },
        { key: 'etfs',     title: t('etfsTitle'),      desc: t('etfsDesc'),      icon: '', cssClass: 'cat-etfs',    typeLabel: 'ETF' },
        { key: 'trackers', title: t('trackersTitle'),  desc: t('trackersDesc'),  icon: '', cssClass: 'cat-trackers', typeLabel: 'ETC' },
    ];

    const globalTickerData = {};

    categories.forEach((cat) => {
        // ── Collect instruments for each commodity in this category ──
        const rows = [];

        commodities.forEach(commodityData => {
            if (!commodityData[cat.key]) return;

            const commodity = commodityData.name;

            // Gather all instruments from all platforms
            const allInstruments = [];
            let hasRegionalPicks = false;
            if (cat.key === 'stocks') {
                // Try explicit regional picks first
                const regionOrder = ['nordic', 'european', 'world'];
                regionOrder.forEach(region => {
                    const pick = commodityData.regional?.[region];
                    if (pick) {
                        allInstruments.push({ ...pick, region });
                        hasRegionalPicks = true;
                    }
                });
                // Also include negatively correlated picks ("negatives")
                const reg = commodityData.regional;
                if (reg && Array.isArray(reg["negatives"])) {
                    reg["negatives"].forEach(pick => {
                        allInstruments.push({ ...pick, region: "negatives" });
                        hasRegionalPicks = true;
                    });
                }
            }
            if (!hasRegionalPicks) {
                // Fall back to platform-based lookup
                const platforms = ['avanza', 'nordnet', 'montrose'];
                platforms.forEach(platform => {
                    if (commodityData[cat.key] && commodityData[cat.key][platform]) {
                        commodityData[cat.key][platform].forEach(inst => {
                            allInstruments.push({ ...inst, platform });
                        });
                    }
                });
            }

            // For ETCs/Trackers, always show a row even without data
            const noData = allInstruments.length === 0;
            if (noData && cat.key === 'stocks') return;

            // Best instrument = highest absolute correlation
            const best = noData ? null : allInstruments.reduce((a, b) =>
                Math.abs(a.correlation) > Math.abs(b.correlation) ? a : b
            );

            // Regional picks for stocks (up to 3, sorted by |correlation| desc)
            // Tracker picks for ETCs (2: USD + EUR, highest |r| first — no SEK)
            let regionalPicks = [];
            if (cat.key === 'stocks' && !noData) {
                const regionOrder = ['nordic', 'european', 'world'];
                regionOrder.forEach(region => {
                    const pick = commodityData.regional?.[region];
                    if (pick) regionalPicks.push({ ...pick, region });
                });
                const reg2 = commodityData.regional;
                if (reg2 && Array.isArray(reg2["negatives"])) {
                    reg2["negatives"].forEach(pick => {
                        regionalPicks.push({ ...pick, region: "negatives" });
                    });
                }
                regionalPicks.sort((a, b) => Math.abs(b.correlation) - Math.abs(a.correlation));
                // If no explicit regional picks, infer region from ticker suffix
                if (regionalPicks.length === 0) {
                    const platforms = ['avanza', 'nordnet', 'montrose'];
                    const all = [];
                    platforms.forEach(p => {
                        if (commodityData.stocks?.[p]) {
                            commodityData.stocks[p].forEach(inst => all.push(inst));
                        }
                    });
                    all.forEach(inst => {
                        let region = 'world';
                        if (inst.ticker.includes('.ST') || inst.ticker.includes('.OL') ||
                            inst.ticker.includes('.HE') || inst.ticker.includes('.CO')) {
                            region = 'nordic';
                        } else if (inst.ticker.includes('.L') || inst.ticker.includes('.DE') ||
                                   inst.ticker.includes('.PA') || inst.ticker.includes('.AS')) {
                            region = 'european';
                        }
                        regionalPicks.push({ ...inst, region });
                    });
                    regionalPicks.sort((a, b) => Math.abs(b.correlation) - Math.abs(a.correlation));
                }
            } else if (cat.key === 'trackers' && !noData) {
                // 2 examples per commodity: 1x USD + 1x EUR, highest |r| first (like stocks)
                const byCurrency = { USD: [], EUR: [] };
                const other = [];
                allInstruments.forEach(inst => {
                    const cur = (inst.currency || '').toUpperCase();
                    if (cur === 'USD') byCurrency.USD.push(inst);
                    else if (cur === 'EUR') byCurrency.EUR.push(inst);
                    else {
                        // fallback: infer from suffix if currency missing
                        if (inst.ticker.endsWith('.DE') || inst.ticker.endsWith('.MI') || inst.ticker.endsWith('.PA') || inst.ticker.endsWith('.AS') || inst.ticker.endsWith('.SW')) byCurrency.EUR.push(inst);
                        else if (inst.ticker.endsWith('.L')) {
                            other.push(inst);
                        } else other.push(inst);
                    }
                });
                ['USD','EUR'].forEach(cur => {
                    if (byCurrency[cur].length > 0) {
                        byCurrency[cur].sort((a,b)=> Math.abs(b.correlation)-Math.abs(a.correlation));
                        regionalPicks.push({ ...byCurrency[cur][0], region: cur });
                    }
                });
                if (regionalPicks.length === 0 && other.length > 0) {
                    other.sort((a,b)=> Math.abs(b.correlation)-Math.abs(a.correlation));
                    regionalPicks.push({ ...other[0], region: 'other' });
                }
                // Highest |correlation| first, like stocks
                regionalPicks.sort((a,b)=> Math.abs(b.correlation)-Math.abs(a.correlation));
            }

            // Store globally for click selection
            const instKey = `${commodity}-${cat.key}`;
            if (!noData) {
                globalTickerData[instKey] = { allInstruments, best };
            }

            rows.push({ commodity, allInstruments, best, regionalPicks, instKey, noData });
        });

        if (rows.length === 0) return;

        // ── Category separator row ──
        const sepRow = document.createElement('tr');
        sepRow.className = 'cat-separator';
        const sepColspan = 8;
        sepRow.innerHTML = `
            <td colspan="${sepColspan}">
                <div class="cat-sep-inner ${cat.cssClass}" title="${cat.desc}">
                    ${cat.icon ? `<span class="cat-sep-icon">${cat.icon}</span>` : ''}
                    <span class="cat-sep-title">${cat.title}</span>
                    <span class="cat-sep-count">${t('countCommodities', { n: rows.length })}</span>
                </div>
            </td>
        `;
        tbody.appendChild(sepRow);

        // ── Data rows ──
        rows.forEach(({ commodity, allInstruments, best, regionalPicks, instKey, noData }) => {
            const row = document.createElement('tr');
            row.className = 'data-row' + (noData ? ' row-no-data' : '');
            row.dataset.commodity = commodity;
            row.dataset.category = cat.key;
            if (noData) {
                const missingKey = cat.key === 'etfs' ? 'noEtfDataTooltip' : 'noTrackerDataTooltip';
                row.title = t(missingKey);
            }

            // Commodity name
            const commCell = document.createElement('td');
            commCell.innerHTML = `<span class="comm-name">${tCommodity(commodity)}</span>`;
            row.appendChild(commCell);

            // Instruments cell
            const instCell = document.createElement('td');
            if ((cat.key === 'stocks' || cat.key === 'trackers') && regionalPicks.length > 0) {
                // Show up to 3 picks (stocks: nordic/european/world, trackers: USD/EUR)
                const wrapper = document.createElement('div');
                wrapper.className = 'inst-cell';
                regionalPicks.forEach((pick, i) => {
                    if (i > 0) {
                        const sep = document.createElement('span');
                        sep.className = 'inst-sep';
                        sep.textContent = '·';
                        wrapper.appendChild(sep);
                    }
                    const pickEl = document.createElement('span');
                    const isBest = pick.ticker === best.ticker;
                    pickEl.className = `inst-pick ${isBest ? 'selected' : ''}`;
                    pickEl.dataset.ticker = pick.ticker;
                    pickEl.dataset.instKey = instKey;
                    pickEl.dataset.region = pick.region || '';
                    pickEl.innerHTML = `
                        <span class="inst-ticker">${pick.ticker}</span>
                    `;
                    // For trackers show currency in tooltip, for stocks show name
                    if (cat.key === 'trackers') {
                        pickEl.title = `${pick.name} [${pick.region}] · ρ: ${pick.correlation >= 0 ? '+' : ''}${pick.correlation.toFixed(3)} · β: ${pick.beta.toFixed(3)}`;
                    } else {
                        pickEl.title = `${pick.name} · ρ: ${pick.correlation >= 0 ? '+' : ''}${pick.correlation.toFixed(3)} · β: ${pick.beta.toFixed(3)}`;
                    }
                    wrapper.appendChild(pickEl);
                });
                instCell.appendChild(wrapper);
            } else if (best) {
                const wrapper = document.createElement('div');
                wrapper.className = 'inst-cell';
                const pickEl = document.createElement('span');
                pickEl.className = 'inst-pick selected';
                pickEl.dataset.ticker = best.ticker;
                pickEl.dataset.instKey = instKey;
                pickEl.title = best.name;
                pickEl.innerHTML = `
                    <span class="inst-ticker">${best.ticker}</span>
                    <span class="inst-name">${best.name || ''}</span>
                `;
                wrapper.appendChild(pickEl);
                instCell.appendChild(wrapper);
            } else {
                instCell.innerHTML = '<span class="inst-none">—</span>';
            }
            row.appendChild(instCell);

            // Type badge
            const typeCell = document.createElement('td');
            if (best) {
                if (cat.key === 'stocks') {
                    const regionLabels =                 { nordic: t('thNordic'), european: t('thEuropean'), world: t('thWorld') };
                    const region = best.region || (best.ticker.includes('.ST') ? 'nordic' : 'world');
                    typeCell.innerHTML = `<span class="type-badge stk">${regionLabels[region] || region}</span>`;
                } else if (cat.key === 'etfs') {
                    typeCell.innerHTML = `<span class="type-badge etf">ETF</span>`;
                } else {
                    typeCell.innerHTML = `<span class="type-badge etc">ETC</span>`;
                }
            } else {
                typeCell.innerHTML = '<span class="inst-none">—</span>';
            }
            row.appendChild(typeCell);

            // Currency (USD/EUR) — updates when tracker is switched
            const currencyCell = document.createElement('td');
            currencyCell.className = 'currency-cell';
            if (best && best.currency) {
                currencyCell.innerHTML = `<span class="metric-val">${best.currency}</span>`;
            } else {
                currencyCell.innerHTML = '<span class="metric-val">—</span>';
            }
            row.appendChild(currencyCell);

            // Broker
            const brokerCell = document.createElement('td');
            brokerCell.className = 'broker-cell';
            brokerCell.innerHTML = renderBrokerCell(best?.brokers || []);
            row.appendChild(brokerCell);

            // ρ (correlation)
            const corrCell = document.createElement('td');
            if (best) {
                const cls = best.correlation >= 0 ? 'pos' : 'neg';
                const sign = best.correlation >= 0 ? '+' : '';
                corrCell.innerHTML = `<span class="metric-val ${cls}">${sign}${best.correlation.toFixed(3)}</span>`;
            } else {
                corrCell.innerHTML = '<span class="metric-val">—</span>';
            }
            row.appendChild(corrCell);

            // β (beta)
            const betaCell = document.createElement('td');
            if (best) {
                betaCell.innerHTML = `<span class="metric-val">${best.beta.toFixed(3)}</span>`;
            } else {
                betaCell.innerHTML = '<span class="metric-val">—</span>';
            }
            row.appendChild(betaCell);

            // R²
            const r2Cell = document.createElement('td');
            if (best) {
                r2Cell.innerHTML = `<span class="metric-val">${(best.r_squared * 100).toFixed(1)}%</span>`;
            } else {
                r2Cell.innerHTML = '<span class="metric-val">—</span>';
            }
            row.appendChild(r2Cell);

            tbody.appendChild(row);
        });
    });

    // ── Click handler for instrument selection ──
    tbody.addEventListener('click', (e) => {
        const pickEl = e.target.closest('.inst-pick');
        const ticker = pickEl?.dataset?.ticker;
        const instKey = pickEl?.dataset?.instKey;
        if (!ticker || !instKey) return;

        const data = globalTickerData[instKey];
        if (!data) return;

        const instrumentData = data.allInstruments.find(inst => inst.ticker === ticker);
        if (!instrumentData) return;

        // Find the row
        const row = e.target.closest('tr.data-row');
        if (!row) return;

        // Update selected state in this row's instruments
        row.querySelectorAll('.inst-pick').forEach(el => el.classList.remove('selected'));
        if (pickEl) pickEl.classList.add('selected');

        // Update metric cells in this row (column order: Commodity, Instruments, Type, Currency, Broker, ρ, β, R²)
        const cls = instrumentData.correlation >= 0 ? 'pos' : 'neg';
        const sign = instrumentData.correlation >= 0 ? '+' : '';
        row.cells[5].innerHTML = `<span class="metric-val ${cls}">${sign}${instrumentData.correlation.toFixed(3)}</span>`;
        row.cells[6].innerHTML = `<span class="metric-val">${instrumentData.beta.toFixed(3)}</span>`;
        row.cells[7].innerHTML = `<span class="metric-val">${(instrumentData.r_squared * 100).toFixed(1)}%</span>`;

        // Update Currency cell (USD/EUR) — for trackers/etfs
        const currencyCell = row.cells[3];
        if (currencyCell && currencyCell.classList.contains('currency-cell')) {
            if (instrumentData.currency) {
                currencyCell.innerHTML = `<span class="metric-val">${instrumentData.currency}</span>`;
            } else {
                currencyCell.innerHTML = '<span class="metric-val">—</span>';
            }
        }

        // Update Broker cell
        const brokerCell = row.cells[4];
        if (brokerCell && brokerCell.classList.contains('broker-cell')) {
            brokerCell.innerHTML = renderBrokerCell(instrumentData.brokers || []);
        }

        // Update Type badge for stocks when a different regional pick is clicked
        // For trackers the type stays ETC regardless of USD/EUR/SEK pick
        if (pickEl && pickEl.dataset.region && row.dataset.category === 'stocks') {
            const regionLabels =                 { nordic: t('thNordic'), european: t('thEuropean'), world: t('thWorld') };
            const region = pickEl.dataset.region;
            row.cells[2].innerHTML = `<span class="type-badge stk">${regionLabels[region] || region}</span>`;
        }
    });

    table.appendChild(tbody);
    container.appendChild(table);
}

// ---------------------------------------------------------------------------
// Password gate for the separate fund project tab (#funds)
// ---------------------------------------------------------------------------
function restoreFundsLock() {
    try {
        fundsUnlocked = localStorage.getItem(FUNDS_UNLOCK_KEY) === '1';
    } catch (e) {
        fundsUnlocked = false;
    }
    if (!fundsUnlocked) setFundsLockedPlaceholder();
    updateFundsLockUI();
}

// Deliberately not a .skeleton — the site-wide hideSkeletons() strips those
// once the main data loads, which would leave an empty bordered box here.
function setFundsLockedPlaceholder() {
    const container = document.getElementById('fundTop10Container');
    if (container) {
        container.innerHTML = `<p class="funds-locked-note">${t('fundsLockedNote')}</p>`;
    }
    const dateEl = document.getElementById('fundUpdatedDate');
    if (dateEl) dateEl.textContent = '';
}

function updateFundsLockUI() {
    const icon = document.getElementById('fundsLockIcon');
    if (icon) {
        icon.textContent = fundsUnlocked ? '🔓' : '🔒';
    }
    const btn = document.getElementById('fundsTabBtn');
    if (btn) {
        btn.classList.toggle('is-unlocked', fundsUnlocked);
        btn.title = fundsUnlocked ? t('fundsUnlockTitle') : t('fundsLockTitle');
    }
    const relock = document.getElementById('fundsRelockBtn');
    if (relock) {
        relock.classList.toggle('hidden', !fundsUnlocked);
    }
    // refreshLanguageUI() only re-renders the fund table when unlocked, so
    // re-apply the locked note here (this runs on I18n.onLangChange) to keep
    // it in the current language.
    if (!fundsUnlocked) setFundsLockedPlaceholder();
}

function openFundsLockModal() {
    const modal = document.getElementById('fundsLockModal');
    if (!modal) return;
    modal.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    const err = document.getElementById('fundsLockError');
    if (err) err.classList.add('hidden');
    const input = document.getElementById('fundsLockInput');
    if (input) {
        input.value = '';
        input.focus();
    }
}

function closeFundsLockModal() {
    const modal = document.getElementById('fundsLockModal');
    if (!modal) return;
    if (modal.classList.contains('hidden')) return;
    modal.classList.add('hidden');
    document.body.style.overflow = '';
}

function showFundsLockError() {
    const err = document.getElementById('fundsLockError');
    if (err) err.classList.remove('hidden');
    const input = document.getElementById('fundsLockInput');
    if (input) {
        input.value = '';
        input.focus();
    }
}

// Pure credential check — navigation is the caller's job.
function unlockFunds(password) {
    if (password !== FUNDS_PASSWORD) return false;
    fundsUnlocked = true;
    try {
        localStorage.setItem(FUNDS_UNLOCK_KEY, '1');
    } catch (e) {
        // Storage unavailable — stay unlocked for this page view only
    }
    updateFundsLockUI();
    return true;
}

function lockFunds() {
    fundsUnlocked = false;
    try {
        localStorage.removeItem(FUNDS_UNLOCK_KEY);
    } catch (e) {
        // ignore
    }
    // Drop the rendered table too, so it does not linger in the DOM while locked
    fundTop10Data = null;
    setFundsLockedPlaceholder();
    updateFundsLockUI();
    activateTab('portfolio');
    history.replaceState(null, '', '#portfolio');
}

// Returns true if the funds tab may be opened.
function requestFundsTab() {
    if (fundsUnlocked) return true;
    openFundsLockModal();
    return false;
}

function setupFundsLock() {
    restoreFundsLock();

    const form = document.getElementById('fundsLockForm');
    if (form) {
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            const input = document.getElementById('fundsLockInput');
            if (unlockFunds(input ? input.value : '')) {
                closeFundsLockModal();
                activateTab('funds');
                history.replaceState(null, '', '#funds');
                loadFundTop10();
            } else {
                showFundsLockError();
            }
        });
    }

    const cancelBtn = document.getElementById('fundsLockCancelBtn');
    if (cancelBtn) cancelBtn.addEventListener('click', closeFundsLockModal);

    const closeBtn = document.getElementById('fundsLockCloseBtn');
    if (closeBtn) closeBtn.addEventListener('click', closeFundsLockModal);

    const relockBtn = document.getElementById('fundsRelockBtn');
    if (relockBtn) relockBtn.addEventListener('click', lockFunds);
}

// Load and display the separate fund project (top 20 funds by 1-year return)
async function loadFundTop10() {
    const container = document.getElementById('fundTop10Container');
    if (!fundsUnlocked) return;
    try {
        const cacheBuster = new Date().getTime();
        const response = await fetch(`/fond_top10.json?v=${cacheBuster}`);
        if (!response.ok) throw new Error('no fund data');
        const data = await response.json();
        fundTop10Data = data.funds || [];
        const dateEl = document.getElementById('fundUpdatedDate');
        if (dateEl && data.metadata && data.metadata.analysis_date) {
            dateEl.textContent = data.metadata.analysis_date;
        }
        displayFundTop10(fundTop10Data);
    } catch (error) {
        console.error('Error loading fund top 10:', error);
        if (container) {
            container.innerHTML = `<p class="no-stock">${t('dataNotAvailable')}</p>`;
        }
    }
}

function escHtml(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function displayFundTop10(funds) {
    const container = document.getElementById('fundTop10Container');
    if (!container) return;
    container.innerHTML = '';

    if (!funds || funds.length === 0) {
        container.innerHTML = `<p class="no-stock">${t('dataNotAvailable')}</p>`;
        return;
    }

    const table = document.createElement('table');
    table.className = 'unified-related-table fund-table';

    const thead = document.createElement('thead');
    thead.innerHTML = `
        <tr>
            <th>#</th>
            <th>${t('thChange')}</th>
            <th>${t('thFund')}</th>
            <th>${t('thCategory')}</th>
            <th title="${t('thCurrencyTitle')}">${t('thCurrency')}</th>
            <th title="${t('thBrokerTitle')}">${t('thBroker')}</th>
            <th>${t('thFee')}</th>
            <th>${t('th1m')}</th>
            <th>${t('th1y')}</th>
            <th>Nordnet</th>
        </tr>
    `;
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    funds.forEach((f) => {
        const row = document.createElement('tr');
        row.className = 'data-row'
            + (f.rank > 10 ? ' fund-lower' : '')
            + (f.rank === 11 ? ' fund-divider' : '');

        const ret = f.yield_1y_pct;
        const retCls = ret >= 0 ? 'pos' : 'neg';
        const retSign = ret >= 0 ? '+' : '';

        const ret1m = f.yield_1m_pct;
        const ret1mHtml = ret1m != null
            ? `<span class="metric-val ${ret1m >= 0 ? 'pos' : 'neg'}">${ret1m >= 0 ? '+' : ''}${ret1m.toFixed(2)}%</span>`
            : '<span class="metric-val">—</span>';

        const changeTxt = `${f.prev_rank != null ? f.prev_rank : 'X'}-->${f.rank}`;

        row.innerHTML = `
            <td><span class="metric-val">${f.rank}</span></td>
            <td><span class="metric-val">${changeTxt}</span></td>
            <td><span class="comm-name">${escHtml(f.name)}</span><br><span class="inst-name">${escHtml(f.isin)}</span></td>
            <td><span class="type-badge etc">${escHtml(f.category)}</span></td>
            <td><span class="metric-val">${escHtml(f.currency)}</span></td>
            <td class="broker-cell"><span class="brk-pill brk-nordnet" title="Nordnet">N</span></td>
            <td><span class="metric-val">${f.avg_fee_pct != null ? f.avg_fee_pct.toFixed(2) + '%' : '—'}</span></td>
            <td>${ret1mHtml}</td>
            <td><span class="metric-val ${retCls}">${retSign}${ret.toFixed(2)}%</span></td>
            <td><a href="${escHtml(f.nordnet_url)}" target="_blank" rel="noopener">→</a></td>
        `;
        tbody.appendChild(row);
    });
    table.appendChild(tbody);
    container.appendChild(table);
}

// Initialize on page load
document.addEventListener('DOMContentLoaded', init);

// Load portfolio model performance
async function loadModelPerformance() {
    const container = document.getElementById('modelPerformance');
    if (!container) return;

    try {
        const [metricsResp, commResp, eqResp, expMetricsResp] = await Promise.all([
            fetch('/portfolio_metrics.json?v=' + Date.now()),
            fetch('/commodity_metrics.json?v=' + Date.now()),
            fetch('/equity_curves.json?v=' + Date.now()),
            fetch('/experimental_metrics.json?v=' + Date.now()),
        ]);

        if (!metricsResp.ok) {
            hideSkeletons();
            container.innerHTML = `<p class="no-stock">${t('modelNotAvailable')}</p>`;
            return;
        }

        const metricsData = await metricsResp.json();
        metricsDataGlobal = metricsData;
        const commData = commResp.ok ? await commResp.json() : null;
        if (eqResp.ok) {
            equityCurveData = await eqResp.json();
        } else {
            equityCurveData = null;
        }
        const expMetrics = expMetricsResp.ok ? await expMetricsResp.json() : null;

        const signalDate = new Date(metricsData.date);
        const today = new Date();
        const daysDiff = Math.floor((today - signalDate) / (1000 * 60 * 60 * 24));
        if (daysDiff > 30) {
            container.innerHTML = `<p class="no-stock">${t('modelStale')}</p>`;
            return;
        }

        function fmtPct(v) { return v != null ? (v * 100).toFixed(2) + '%' : '—'; }
        function fmtNum(v) { return v != null ? v.toFixed(2) : '—'; }
        function riskClass(v) { return v >= 0 ? 'positive' : 'negative'; }

        const combos = [
            {
                key: 'low_short',
                riskLabel: t('riskModelLow'),
                modeLabel: t('allocModeLongShort'),
                metrics: metricsData.metrics || null,
                trades: {
                    avg: metricsData.avg_trades_per_year,
                    hold: metricsData.avg_hold_days,
                    std: metricsData.std_hold_days,
                },
                windowDays: metricsData.window_days,
            },
            {
                key: 'low_long',
                riskLabel: t('riskModelLow'),
                modeLabel: t('allocModeLongOnly'),
                metrics: metricsData.metrics_long_only || metricsData.metrics || null,
                trades: {
                    avg: metricsData.avg_trades_per_year_long,
                    hold: metricsData.avg_hold_days_long,
                    std: metricsData.std_hold_days_long,
                },
                windowDays: metricsData.window_days,
            },
            {
                key: 'exp_short',
                riskLabel: t('riskModelHigh'),
                modeLabel: t('allocModeLongShort'),
                metrics: expMetrics || null,
                trades: {
                    avg: expMetrics && expMetrics.avg_trades_per_year,
                    hold: expMetrics && expMetrics.avg_hold_days,
                    std: expMetrics && expMetrics.std_hold_days,
                },
                windowDays: expMetrics && expMetrics.window_days,
            },
            {
                key: 'exp_long',
                riskLabel: t('riskModelHigh'),
                modeLabel: t('allocModeLongOnly'),
                metrics: (expMetrics && expMetrics.long_only) || null,
                trades: {
                    avg: expMetrics && expMetrics.long_only && expMetrics.long_only.avg_trades_per_year,
                    hold: expMetrics && expMetrics.long_only && expMetrics.long_only.avg_hold_days,
                    std: expMetrics && expMetrics.long_only && expMetrics.long_only.std_hold_days,
                },
                windowDays: expMetrics && expMetrics.long_only && expMetrics.long_only.window_days,
            },
        ];

        const activeKey = (currentRiskModel === 'exp' ? 'exp' : 'low')
            + '_' + (longOnlyMode ? 'long' : 'short');
        const valCls = (v, fn) => (v != null ? fn(v) : '');
        const rowDefs = [
            {
                label: t('metricCumRet'), hint: t('metricCumRetHint'),
                value: c => fmtPct(c.metrics && c.metrics.cumulative_return),
                cls: c => valCls(c.metrics && c.metrics.cumulative_return, riskClass),
            },
            {
                label: t('metricAnnRet'), hint: t('metricAnnRetHint'),
                value: c => fmtPct(c.metrics && c.metrics.annualized_return),
                cls: c => valCls(c.metrics && c.metrics.annualized_return, riskClass),
            },
            {
                label: t('metricTestPeriod'), hint: '',
                value: c => (c.windowDays != null
                    ? (c.windowDays / 252).toFixed(2) + ' ' + t('years')
                    : '—'),
                cls: () => '',
            },
            {
                label: t('metricSharpe'), hint: t('metricSharpeHint'),
                value: c => fmtNum(c.metrics && c.metrics.sharpe_ratio),
                cls: c => valCls(c.metrics && c.metrics.sharpe_ratio, riskClass),
            },
            {
                label: t('metricMaxDD'), hint: t('metricMaxDD'),
                value: c => fmtPct(c.metrics && c.metrics.max_drawdown),
                cls: c => valCls(c.metrics && c.metrics.max_drawdown, riskClass),
            },
            {
                label: t('metricWinRate'), hint: t('metricWinRate'),
                value: c => fmtPct(c.metrics && c.metrics.win_rate),
                cls: () => '',
            },
            {
                label: t('metricProfitFactor'), hint: t('metricProfitFactor'),
                value: c => fmtNum(c.metrics && c.metrics.profit_factor),
                cls: c => (c.metrics && c.metrics.profit_factor != null
                    ? riskClass(c.metrics.profit_factor - 1) : ''),
            },
            {
                label: t('metricAvgTrades'), hint: t('metricAvgTradesHint'),
                value: c => (c.trades.avg != null ? c.trades.avg.toFixed(1) : '—'),
                cls: () => '',
            },
            {
                label: t('metricAvgHold'), hint: t('metricAvgHoldHint'),
                value: c => (c.trades.hold != null ? c.trades.hold.toFixed(1) : '—'),
                cls: () => '',
            },
            {
                label: t('metricStdHold'), hint: t('metricStdHold'),
                value: c => (c.trades.std != null ? c.trades.std.toFixed(1) : '—'),
                cls: () => '',
            },
        ];

        const comboClass = c => `combo-${c.key}` + (c.key === activeKey ? ' model-col-active' : '');

        let html = '';
        html += `<div class="model-perf-block">`;
        html += `<table class="model-perf-table model-perf-table-4col">`;
        html += `<thead>`;
        html += `<tr class="model-group-row">`;
        html += `<th rowspan="2" class="metric-head">${t('metricColumn')}</th>`;
        html += `<th colspan="2" class="model-group model-group-low">${t('riskModelLow')}</th>`;
        html += `<th colspan="2" class="model-group model-group-high">${t('riskModelHigh')}</th>`;
        html += `</tr>`;
        html += `<tr>`;
        combos.forEach(c => {
            html += `<th class="mode-head ${comboClass(c)}">${c.modeLabel}</th>`;
        });
        html += `</tr>`;
        html += `</thead><tbody>`;
        rowDefs.forEach(r => {
            const hint = r.hint ? r.hint.replace(/"/g, '&quot;') : '';
            html += `<tr><td${hint ? ` title="${hint}"` : ''}>${r.label}</td>`;
            combos.forEach(c => {
                const cls = [comboClass(c), r.cls(c)].filter(Boolean).join(' ');
                html += `<td class="${cls}">${r.value(c)}</td>`;
            });
            html += `</tr>`;
        });
        html += `</tbody></table></div>`;

        // ── Per-commodity table ──
        if (commData && commData.commodities && commData.commodities.length > 0) {
            commodityMetricsData = commData;
            html += `<div id="commoditySummary">${renderCommoditySummary(commData)}</div>`;
        }

        hideSkeletons();
        container.innerHTML = html;



        drawPerformanceChart();

    } catch (err) {
        console.error('Error loading model performance:', err);
        hideSkeletons();
        container.innerHTML = `<p class="no-stock">${t('modelNotAvailable')}</p>`;
    }
}

function renderCommoditySummary(commData) {
    if (!commData || !commData.commodities || commData.commodities.length === 0) return '';

    const isSv = window.I18n && I18n.getLang() === 'sv';
    const sharpeHint = isSv
        ? 'Sharpe-kvot: riskjusterad avkastning. Högre är bättre, >1 är bra, >2 är utmärkt'
        : 'Sharpe ratio: risk-adjusted return. Higher is better, >1 is good, >2 is excellent';

    function fmtPct(v) { return v != null ? (v * 100).toFixed(2) + '%' : '—'; }
    function fmtNum(v) { return v != null ? v.toFixed(2) : '—'; }
    function riskClass(v) { return v >= 0 ? 'positive' : 'negative'; }

    let html = `<h4 style="margin:0.75rem 0 0.4rem;color:var(--text-primary);font-size:0.95rem">${t('perCommoditySummary')}</h4>`;
    html += `<div class="comm-perf-table-wrap"><table class="comm-perf-table">
        <thead><tr><th>${t('thCommodity')}</th><th>${t('thCumRet')}</th><th>${t('thAnnRet')}</th><th title="${sharpeHint}">${t('thSharpe')}</th><th title="${t('thMaxDDTitle')}">${t('thMaxDD')}</th><th title="${t('thTradesTitle')}">${t('thTrades')}</th><th title="${t('thAvgHoldTitle')}">${t('thAvgHold')}</th><th title="${t('thStdHoldTitle')}">${t('thStdHold')}</th></tr></thead><tbody>`;

    commData.commodities.forEach(c => {
        const sv = (longOnlyMode && c.long_only) ? c.long_only : (c.semi_vol || {});
        const trades = (longOnlyMode && c.long_only) ? c.long_only.trades : c.trades;
        const avgHold = (longOnlyMode && c.long_only) ? c.long_only.avg_hold : c.avg_hold;
        const stdHold = (longOnlyMode && c.long_only) ? c.long_only.std_hold : c.std_hold;
        html += `<tr>
            <td class="comm-name">${tCommodity(c.label)}</td>
            <td class="${riskClass(sv.cum_ret)}">${fmtPct(sv.cum_ret)}</td>
            <td class="${riskClass(sv.ann_ret)}">${fmtPct(sv.ann_ret)}</td>
            <td class="${riskClass(sv.sharpe)}">${fmtNum(sv.sharpe)}</td>
            <td class="${riskClass(sv.max_dd)}">${fmtPct(sv.max_dd)}</td>
            <td>${trades != null ? trades : '—'}</td>
            <td>${avgHold != null ? avgHold : '—'}</td>
            <td>${stdHold != null ? stdHold : '—'}</td>
        </tr>`;
    });

    html += `</tbody></table></div>`;
    return html;
}

function switchRiskModel(model) {
    currentRiskModel = model;
    // The same two model buttons can live in the sticky #modeBar (portfolio)
    // and in #riskModelBar (history); keep every instance in sync.
    document.querySelectorAll('.risk-tab[data-model]').forEach(btn => {
        btn.classList.toggle('risk-tab-active', btn.dataset.model === model);
    });
    document.querySelectorAll('.risk-panel').forEach(p => {
        p.style.display = 'none';
    });
    if (model === 'high') {
        const panel = document.getElementById('riskPanelHigh');
        if (panel) panel.style.display = '';
    }
    renderSignalDots();
    renderAllocation();
    renderPerformanceStats();
    renderHistoryTable();
    drawPerformanceChart();
}

function switchRiskTab(tab) {
    switchRiskModel(tab);
}

function setupRiskModelBar() {
    const modeBar = document.getElementById('modeBar');
    const riskBar = document.getElementById('riskModelBar');
    const activeTab = document.querySelector('.tab-btn.active')?.dataset.tab;
    const showModeBar = activeTab === 'portfolio' || activeTab === 'history';
    const lowLabel = t('riskModelLow');
    const highLabel = t('riskModelHigh');
    const riskModelButtons = `
        <button class="risk-tab ${currentRiskModel === 'high' ? 'risk-tab-active' : ''}" data-model="high" onclick="switchRiskModel('high')">${lowLabel}</button>
        <button class="risk-tab ${currentRiskModel === 'exp' ? 'risk-tab-active' : ''}" data-model="exp" onclick="switchRiskModel('exp')">${highLabel}</button>
    `;

    if (modeBar) {
        if (!showModeBar) {
            modeBar.innerHTML = '';
        } else {
            // On the portfolio tab both risk models can be selected directly
            // in the sticky bar, above the long/short allocation buttons.
            const riskRow = activeTab === 'portfolio'
                ? `<div class="mode-bar-row risk-model-row" id="portfolioRiskModelBar">${riskModelButtons}</div>`
                : '';
            modeBar.innerHTML = `
                ${riskRow}
                <div class="mode-bar-row alloc-mode-row">
                    <button class="risk-tab ${!longOnlyMode ? 'risk-tab-active' : ''}" data-mode="long_short" onclick="switchTradingMode('long_short')">${t('allocModeLongShort')}</button>
                    <button class="risk-tab ${longOnlyMode ? 'risk-tab-active' : ''}" data-mode="long_only" onclick="switchTradingMode('long_only')">${t('allocModeLongOnly')}</button>
                </div>
            `;
        }
    }

    if (riskBar) {
        if (activeTab !== 'history') {
            riskBar.innerHTML = '';
        } else {
            riskBar.innerHTML = riskModelButtons;
        }
    }
}
