/**
 * Config 双面读取：volatile 字段在运行时是访问器（须 .get()），
 * 非 volatile 字段/裸对象原样返回。settings.describe 只暴露含 volatile
 * 字段的插件命名空间，因此参谋长配置的六个可编辑字段标了 .volatile()。
 */
export function readConfigValue(value) {
  return value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
}

export function readConfig(config, key) {
  return readConfigValue(config?.[key])
}
