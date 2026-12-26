// ST-BME: 面板「召回 → 启动效应（实验性）」设置的同步与绑定

const PRIMING_CHECKBOXES = [
  ["bme-setting-recall-priming-enabled", "recallEnablePriming", false],
  ["bme-setting-recall-learned-links-enabled", "recallEnableLearnedLinks", false],
];

// [元素 id, 设置键, 默认值, 最小, 最大, 是否整数]
const PRIMING_NUMBERS = [
  ["bme-setting-recall-priming-weight", "recallPrimingWeight", 0.1, 0, 10, false],
  ["bme-setting-recall-priming-decay", "recallPrimingDecay", 0.5, 0, 5, false],
  ["bme-setting-recall-learned-link-rate", "recallLearnedLinkRate", 0.02, 0, 1, false],
  ["bme-setting-recall-learned-link-lambda", "recallLearnedLinkLambda", 0.995, 0, 1, false],
  ["bme-setting-recall-turns-per-day", "recallTurnsPerDay", 30, 1, 1000, true],
];

/**
 * 把当前设置写入面板控件。
 * @param {object} settings
 * @param {{setCheckboxValue: Function, setInputValue: Function}} helpers
 */
export function syncPrimingSettings(settings, { setCheckboxValue, setInputValue }) {
  for (const [id, key, fallback] of PRIMING_CHECKBOXES) {
    setCheckboxValue(id, settings?.[key] ?? fallback);
  }
  for (const [id, key, fallback] of PRIMING_NUMBERS) {
    setInputValue(id, settings?.[key] ?? fallback);
  }
}

/**
 * 绑定控件变更到设置补丁。
 * @param {{bindCheckbox: Function, bindFloat: Function, bindNumber: Function, patchSettings: Function}} helpers
 */
export function bindPrimingSettings({ bindCheckbox, bindFloat, bindNumber, patchSettings }) {
  for (const [id, key] of PRIMING_CHECKBOXES) {
    bindCheckbox(id, (checked) => patchSettings({ [key]: checked }));
  }
  for (const [id, key, fallback, min, max, isInt] of PRIMING_NUMBERS) {
    (isInt ? bindNumber : bindFloat)(id, fallback, min, max, (value) =>
      patchSettings({ [key]: value }),
    );
  }
}
