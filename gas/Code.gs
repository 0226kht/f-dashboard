function doGet() {
  return HtmlService.createHtmlOutputFromFile('index')
    .setTitle('한국은행 ECOS 환율 수집기')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function collectEcosRates(startYmd, endYmd) {
  validateInputDates_(startYmd, endYmd);

  var apiKey = getEcosApiKey_();
  if (!apiKey) throw new Error('ECOS API 키가 설정되지 않았습니다.');

  var result = fetchEcosRates_(apiKey, startYmd, endYmd);
  var rows = result.rows;
  var infoMessage = result.infoMessage;
  if (!rows.length) {
    var emptyMsg = infoMessage ? '⚠️ 조회된 데이터가 없습니다. (' + infoMessage + ')' : '⚠️ 조회된 데이터가 없습니다.';
    logMessage_('INFO', '조회 결과 없음', startYmd + '~' + endYmd + (infoMessage ? ' | ' + infoMessage : ''));
    cleanupNonFxSheets_();
    sortFxSheetsByYear_();
    return emptyMsg;
  }

  var grouped = groupRowsByYear_(rows);
  var total = 0;
  Object.keys(grouped).forEach(function (year) {
    var sheet = getOrCreateYearSheet_(year);
    var existing = readFxIndex_(sheet);
    var toWrite = [];
    grouped[year].forEach(function (row) {
      var key = row[0] + '|' + row[1];
      if (!existing[key]) {
        existing[key] = true;
        toWrite.push(row);
      }
    });
    if (toWrite.length) {
      sheet.getRange(sheet.getLastRow() + 1, 1, toWrite.length, FX_CONFIG.FX_HEADERS.length)
        .setValues(toWrite);
      total += toWrite.length;
    }
  });

  cleanupNonFxSheets_();
  sortFxSheetsByYear_();

  logMessage_('SUCCESS', '수동 수집 완료', startYmd + '~' + endYmd + ', ' + total + '건');
  return '✅ 완료: ' + total + '건 (' + startYmd + ' ~ ' + endYmd + ')';
}

function getEcosApiKey_() {
  if (FX_CONFIG.API_KEY && FX_CONFIG.API_KEY.trim()) {
    return FX_CONFIG.API_KEY.trim();
  }
  var propertyName = FX_CONFIG.API_KEY_PROPERTY || 'ECOS_API_KEY';
  var key = PropertiesService.getScriptProperties().getProperty(propertyName);
  return key ? key.trim() : '';
}

function fetchEcosRates_(apiKey, startYmd, endYmd) {
  var all = [];
  var infoMessage = '';
  var startIdx = 1;
  var pageSize = FX_CONFIG.PAGE_SIZE;
  while (true) {
    var endIdx = startIdx + pageSize - 1;
    var url = buildEcosUrl_(apiKey, startYmd, endYmd, startIdx, endIdx);
    var response = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    var parsed = parseEcosResponse_(response);

    if (parsed.infoMessage && !infoMessage) {
      infoMessage = parsed.infoMessage;
    }

    if (!parsed.rows.length) {
      break;
    }
    all = all.concat(parsed.rows);

    if (parsed.total <= endIdx) break;
    startIdx += pageSize;
    Utilities.sleep(300);
  }

  var mapped = all.map(mapEcosRowToSheetRow_).filter(function (row) { return row !== null; });
  return { rows: mapped, infoMessage: infoMessage };
}

function buildEcosUrl_(apiKey, startYmd, endYmd, startIdx, endIdx) {
  var segments = [
    'https://ecos.bok.or.kr/api/StatisticSearch',
    apiKey,
    'json',
    FX_CONFIG.REQUEST_LOCALE,
    startIdx,
    endIdx,
    FX_CONFIG.STAT_CODE,
    'D',
    startYmd,
    endYmd
  ];

  var args = FX_CONFIG.ITEM_CODE_ARGS || ['ALL'];
  for (var i = 0; i < args.length; i++) {
    segments.push(args[i] || 'ALL');
  }

  return segments.join('/');
}

function parseEcosResponse_(response) {
  var status = response.getResponseCode();
  var body = response.getContentText();
  if (status !== 200) {
    logMessage_('ERROR', 'HTTP ' + status, body.slice(0, 500));
    throw new Error('ECOS API 호출 실패 (' + status + ')');
  }

  var json;
  try {
    json = JSON.parse(body);
  } catch (e) {
    logMessage_('ERROR', 'JSON 파싱 실패', body.slice(0, 500));
    throw new Error('ECOS 응답을 해석하지 못했습니다.');
  }

  if (!json) {
    logMessage_('ERROR', 'API 구조 오류', body.slice(0, 500));
    throw new Error('ECOS 응답 형식이 예상과 다릅니다.');
  }

  if (json.RESULT) {
    var topCode = json.RESULT.CODE || '';
    var topMessage = json.RESULT.MESSAGE || json.RESULT.MESSAGE1 || '';
    if (topCode === 'INFO-200') {
      logMessage_('INFO', 'ECOS 무자료 응답', topMessage);
      return { rows: [], total: 0, infoMessage: topMessage || '데이터가 없습니다.' };
    }
    throw new Error('ECOS 오류(' + topCode + '): ' + (topMessage || '알 수 없는 오류'));
  }

  if (!json.StatisticSearch) {
    logMessage_('ERROR', 'API 구조 오류', body.slice(0, 500));
    throw new Error('ECOS 응답 형식이 예상과 다릅니다.');
  }

  var result = json.StatisticSearch;
  if (result.RESULT && result.RESULT.CODE && result.RESULT.CODE !== '0000') {
    var code = result.RESULT.CODE;
    var message = result.RESULT.MESSAGE || result.RESULT.MESSAGE1 || '';
    if (code === 'INFO-200') {
      logMessage_('INFO', 'ECOS 무자료 응답', message);
      return { rows: [], total: 0, infoMessage: message || '데이터가 없습니다.' };
    }
    throw new Error('ECOS 오류(' + code + '): ' + (message || '알 수 없는 오류'));
  }

  var rows = result.row || [];
  var total = Number(result.list_total_count) || rows.length;
  if (rows.length === 0) {
    var msg = result.RESULT && result.RESULT.MESSAGE ? result.RESULT.MESSAGE : '데이터 없음';
    logMessage_('INFO', '빈 응답', msg);
    return { rows: rows, total: total, infoMessage: msg };
  }
  return { rows: rows, total: total, infoMessage: '' };
}

function mapEcosRowToSheetRow_(row) {
  var info = resolveCurrencyInfo_(row);
  if (!info) {
    var code = extractItemCode_(row) || 'undefined';
    var iso = extractCurrencyIso_(row) || '-';
    var fallback = extractItemLabel_(row) || '';
    logMessage_('WARN', '미등록 통화 코드', [code, iso, fallback].join(' / '));
    return null;
  }

  var value = Number(row.DATA_VALUE);
  if (isNaN(value)) {
    logMessage_('WARN', '숫자 변환 실패', JSON.stringify(row));
    return null;
  }

  var perUnit = info.unit && info.unit !== 1 ? value / info.unit : value;
  var ymd = String(row.TIME);
  return [ymd, info.code, perUnit];
}

function resolveCurrencyInfo_(row) {
  var itemCode = extractItemCode_(row);
  if (itemCode && FX_CONFIG.CURRENCY_MAP[itemCode]) {
    return FX_CONFIG.CURRENCY_MAP[itemCode];
  }

  var iso = extractCurrencyIso_(row);
  if (iso) {
    var isoLookup = getCurrencyIsoLookup_();
    if (isoLookup[iso]) return isoLookup[iso];
  }

  var label = extractItemLabel_(row);
  if (label) {
    var normalized = normalizeCurrencyLabel_(label);
    var lookup = getCurrencyLabelLookup_();
    var directKey = label.trim().toUpperCase();
    if (lookup[directKey]) return lookup[directKey];
    if (normalized && lookup[normalized]) return lookup[normalized];
    var stripped = stripWonPrefix_(label).toUpperCase();
    if (stripped && lookup[stripped]) return lookup[stripped];
    var strippedNorm = normalizeCurrencyLabel_(stripWonPrefix_(label));
    if (strippedNorm && lookup[strippedNorm]) return lookup[strippedNorm];
  }
  return null;
}

function extractItemCode_(row) {
  var fields = ['ITEM_CODE', 'ITEM_CODE1', 'ITEM_CODE2', 'ITEM_CODE3', 'ITEM_CODE4'];
  for (var i = 0; i < fields.length; i++) {
    var value = row[fields[i]];
    if (value === undefined || value === null) continue;
    var code = String(value).trim();
    if (!code) continue;
    if (/^\d+$/.test(code) && code.length < 7) {
      code = ('0000000' + code).slice(-7);
    }
    return code;
  }
  return '';
}

function extractItemLabel_(row) {
  var fields = ['ITEM_NAME', 'ITEM_NAME1', 'ITEM_NAME2', 'ITEM_NAME3', 'ITEM_NAME4'];
  for (var i = 0; i < fields.length; i++) {
    var value = row[fields[i]];
    if (value === undefined || value === null) continue;
    var label = String(value).trim();
    if (label) return label;
  }
  return '';
}

var currencyLabelLookupCache_ = null;
var currencyIsoLookupCache_ = null;
function getCurrencyLabelLookup_() {
  if (!currencyLabelLookupCache_) {
    currencyLabelLookupCache_ = {};
    for (var key in FX_CONFIG.CURRENCY_MAP) {
      if (!FX_CONFIG.CURRENCY_MAP.hasOwnProperty(key)) continue;
      var info = FX_CONFIG.CURRENCY_MAP[key];
      if (!info) continue;
      if (info.label) {
        registerCurrencyLabelVariant_(currencyLabelLookupCache_, info.label, info);
        var withoutWon = stripWonPrefix_(info.label);
        if (withoutWon && withoutWon !== info.label) {
          registerCurrencyLabelVariant_(currencyLabelLookupCache_, withoutWon, info);
        }
      }
      if (info.altLabels && info.altLabels.length) {
        for (var i = 0; i < info.altLabels.length; i++) {
          registerCurrencyLabelVariant_(currencyLabelLookupCache_, info.altLabels[i], info);
        }
      }
    }
  }
  return currencyLabelLookupCache_;
}

function getCurrencyIsoLookup_() {
  if (!currencyIsoLookupCache_) {
    currencyIsoLookupCache_ = {};
    for (var key in FX_CONFIG.CURRENCY_MAP) {
      if (!FX_CONFIG.CURRENCY_MAP.hasOwnProperty(key)) continue;
      var info = FX_CONFIG.CURRENCY_MAP[key];
      if (!info) continue;
      var iso = (info.code || '').toUpperCase();
      if (iso) currencyIsoLookupCache_[iso] = info;
      if (info.aliases && info.aliases.length) {
        for (var i = 0; i < info.aliases.length; i++) {
          var alias = String(info.aliases[i] || '').toUpperCase();
          if (alias) currencyIsoLookupCache_[alias] = info;
        }
      }
    }
  }
  return currencyIsoLookupCache_;
}

function normalizeCurrencyLabel_(label) {
  if (!label) return '';
  return String(label || '')
    .replace(/\(.*?\)/g, '')
    .replace(/매매기준율/gi, '')
    .replace(/매매기준/gi, '')
    .replace(/기준율/gi, '')
    .replace(/환율/gi, '')
    .replace(/환\s*율/gi, '')
    .replace(/원\//g, '')
    .replace(/\s+/g, '')
    .toUpperCase();
}

function stripWonPrefix_(label) {
  if (!label) return '';
  return String(label).replace(/^\s*원\//, '').trim();
}

function registerCurrencyLabelVariant_(lookup, value, info) {
  if (!value) return;
  var text = String(value).trim();
  if (!text) return;
  var directKey = text.toUpperCase();
  lookup[directKey] = info;
  var normalized = normalizeCurrencyLabel_(text);
  if (normalized) {
    lookup[normalized] = info;
  }
}

function extractCurrencyIso_(row) {
  var fields = [
    'ITEM_CODE',
    'ITEM_CODE1',
    'ITEM_CODE2',
    'ITEM_CODE3',
    'ITEM_CODE4',
    'ITEM_NAME',
    'ITEM_NAME1',
    'ITEM_NAME2',
    'ITEM_NAME3',
    'ITEM_NAME4',
    'UNIT_NAME'
  ];

  var seen = {};
  var candidates = [];

  for (var i = 0; i < fields.length; i++) {
    var value = row[fields[i]];
    if (value === undefined || value === null) continue;
    var text = String(value).trim();
    if (!text) continue;

    if (/^[A-Z]{3}$/.test(text)) {
      var upper = text.toUpperCase();
      if (!seen[upper]) {
        seen[upper] = true;
        candidates.push(upper);
      }
      continue;
    }

    var matches = text.toUpperCase().match(/\b[A-Z]{3}\b/g);
    if (matches) {
      for (var j = 0; j < matches.length; j++) {
        var iso = matches[j];
        if (!seen[iso]) {
          seen[iso] = true;
          candidates.push(iso);
        }
      }
    }
  }

  if (!candidates.length) return '';

  var lookup = getCurrencyIsoLookup_();
  for (var k = 0; k < candidates.length; k++) {
    if (lookup[candidates[k]]) {
      return candidates[k];
    }
  }

  return candidates[0] || '';
}

function groupRowsByYear_(rows) {
  return rows.reduce(function (acc, row) {
    var year = row[0].slice(0, 4);
    if (!acc[year]) acc[year] = [];
    acc[year].push(row);
    return acc;
  }, {});
}

function getOrCreateYearSheet_(year) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var name = FX_CONFIG.FX_SHEET_PREFIX + year;
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);

  var header = sh.getRange(1, 1, 1, FX_CONFIG.FX_HEADERS.length).getValues()[0];
  if (header.join('|') !== FX_CONFIG.FX_HEADERS.join('|')) {
    sh.clearContents();
    sh.getRange(1, 1, 1, FX_CONFIG.FX_HEADERS.length).setValues([FX_CONFIG.FX_HEADERS]);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, FX_CONFIG.FX_HEADERS.length).setFontWeight('bold');
  }
  return sh;
}

function readFxIndex_(sh) {
  var index = {};
  var last = sh.getLastRow();
  if (last > 1) {
    var values = sh.getRange(2, 1, last - 1, 2).getValues();
    values.forEach(function (row) {
      var date = String(row[0] || '');
      var cur = String(row[1] || '');
      if (date && cur) index[date + '|' + cur] = true;
    });
  }
  return index;
}

function validateInputDates_(startYmd, endYmd) {
  if (!/^\d{8}$/.test(startYmd) || !/^\d{8}$/.test(endYmd) || startYmd > endYmd) {
    throw new Error('YYYYMMDD 형식의 올바른 기간을 입력하세요.');
  }
}

function logMessage_(level, action, detail) {
  Logger.log(
    [
      Utilities.formatDate(new Date(), FX_CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss'),
      level,
      action,
      detail || ''
    ].join(' | ')
  );
}

function cleanupNonFxSheets_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheets = ss.getSheets();
  var fxPrefix = FX_CONFIG.FX_SHEET_PREFIX;
  var fxSheets = sheets.filter(function (sheet) {
    return sheet.getName().lastIndexOf(fxPrefix, 0) === 0;
  });

  if (!fxSheets.length) {
    return;
  }

  for (var i = sheets.length - 1; i >= 0; i--) {
    var sheet = sheets[i];
    if (sheet.getName().lastIndexOf(fxPrefix, 0) !== 0) {
      ss.deleteSheet(sheet);
    }
  }
}

function sortFxSheetsByYear_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var fxPrefix = FX_CONFIG.FX_SHEET_PREFIX;
  var sheets = ss.getSheets();
  var fxSheets = [];

  for (var i = 0; i < sheets.length; i++) {
    var sheet = sheets[i];
    var name = sheet.getName();
    if (name.lastIndexOf(fxPrefix, 0) !== 0) continue;
    var year = parseInt(name.slice(fxPrefix.length), 10);
    if (isNaN(year)) continue;
    fxSheets.push({ sheet: sheet, year: year });
  }

  if (fxSheets.length < 2) {
    return;
  }

  fxSheets.sort(function (a, b) {
    return a.year - b.year;
  });

  for (var j = 0; j < fxSheets.length; j++) {
    ss.setActiveSheet(fxSheets[j].sheet);
    ss.moveActiveSheet(j + 1);
  }
}
