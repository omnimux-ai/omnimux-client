/**
 * @file schema-lint.mjs
 * @description Layer 1 契约验证器：对 DSH 工具进行深层 JSON Schema 与元数据合规校验
 */

const VALID_SCHEMA_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'object', 'array', 'null']);
const UNSUPPORTED_SCHEMA_KEYWORDS = new Set([
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'pattern',
  'format',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minProperties',
  'maxProperties',
  'anyOf',
  'allOf',
  'not',
  'nullable',
  '$ref',
  '$defs',
]);

/**
 * 递归验证一个 JSON Schema 片段是否符合 DSH Harness 与模型适配器支持子集
 * @param {object} schema
 * @param {string} path
 * @param {{ isRoot?: boolean }} [opts]
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateJsonSchema(schema, path = 'parameters', { isRoot = false } = {}) {
  const errors = [];

  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { valid: false, errors: [`${path} 必须是非空对象 (Object)`] };
  }

  for (const key of Object.keys(schema)) {
    if (UNSUPPORTED_SCHEMA_KEYWORDS.has(key)) {
      errors.push(`${path} 使用了 DSH 不支持的 JSON Schema 关键字 "${key}"`);
    }
  }

  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean') {
    errors.push(`${path}.additionalProperties 必须为布尔值`);
  }

  // 1. 类型校验（DSH 不支持 type 数组）
  if (schema.type !== undefined) {
    if (typeof schema.type === 'string') {
      if (!VALID_SCHEMA_TYPES.has(schema.type)) {
        errors.push(`${path}.type 具有非法类型: "${schema.type}"`);
      }
    } else {
      errors.push(`${path}.type 必须为单个字符串（不支持数组联合类型；请改用 oneOf）`);
    }
  }

  // 2. oneOf 校验（不能与 type 共存；根对象不得用 oneOf 代替 properties）
  if (schema.oneOf !== undefined) {
    if (schema.type !== undefined) {
      errors.push(`${path} 的 oneOf 不能与 type 共存`);
    }
    if (isRoot && !schema.properties) {
      errors.push(`${path} 根对象禁止使用无 properties 的 oneOf（Anthropic 适配器会丢弃全部参数）`);
    }
    if (!Array.isArray(schema.oneOf) || schema.oneOf.length < 2) {
      errors.push(`${path}.oneOf 必须是长度至少为 2 的数组`);
    } else {
      schema.oneOf.forEach((branch, index) => {
        const sub = validateJsonSchema(branch, `${path}.oneOf[${index}]`, { isRoot: false });
        if (!sub.valid) {
          errors.push(...sub.errors);
        }
      });
    }
  }

  // 3. properties 校验
  if (schema.properties !== undefined) {
    if (typeof schema.properties !== 'object' || schema.properties === null || Array.isArray(schema.properties)) {
      errors.push(`${path}.properties 必须为对象映射 (key -> schema)`);
    } else {
      for (const [propKey, propSchema] of Object.entries(schema.properties)) {
        const sub = validateJsonSchema(propSchema, `${path}.properties.${propKey}`, { isRoot: false });
        if (!sub.valid) {
          errors.push(...sub.errors);
        }
      }
    }
  }

  // 4. required 完整性校验：所有 required 字段必须在 properties 里定义
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required)) {
      errors.push(`${path}.required 必须为数组`);
    } else {
      const props = schema.properties || {};
      for (const reqField of schema.required) {
        if (typeof reqField !== 'string') {
          errors.push(`${path}.required 中的项必须为字符串`);
        } else if (!Object.hasOwn(props, reqField)) {
          errors.push(`${path}.required 声明了必填字段 "${reqField}"，但该字段未在 properties 中声明`);
        }
      }
    }
  }

  // 5. items 校验（array 必须声明 items）
  if (schema.type === 'array') {
    if (schema.items === undefined) {
      errors.push(`${path} 为 array 类型但缺少 items 声明`);
    } else {
      const itemSub = validateJsonSchema(schema.items, `${path}.items`, { isRoot: false });
      if (!itemSub.valid) {
        errors.push(...itemSub.errors);
      }
    }
  }

  // 6. enum 结构完整性校验（非空、JSON 合法值、规范化去重、与 type 一致）
  if (schema.enum !== undefined) {
    const canonicalEnumKey = (val) => {
      if (val === undefined) return 'undefined';
      if (typeof val === 'number') {
        if (Number.isNaN(val)) return 'number:NaN';
        if (!Number.isFinite(val)) return `number:${String(val)}`;
        return `number:${Object.is(val, -0) ? '0' : String(val)}`;
      }
      if (val === null || typeof val !== 'object') return `${typeof val}:${JSON.stringify(val)}`;
      if (Array.isArray(val)) return `array:[${val.map(canonicalEnumKey).join(',')}]`;
      const keys = Object.keys(val).sort();
      return `object:{${keys.map((k) => `${JSON.stringify(k)}:${canonicalEnumKey(val[k])}`).join(',')}}`;
    };
    const formatEnumValue = (val) => {
      if (val === undefined) return 'undefined';
      if (typeof val === 'number' && !Number.isFinite(val)) return String(val);
      return JSON.stringify(val);
    };
    if (!Array.isArray(schema.enum) || schema.enum.length === 0) {
      errors.push(`${path}.enum 必须是非空数组`);
    } else {
      const seen = new Set();
      for (const value of schema.enum) {
        if (value === undefined) {
          errors.push(`${path}.enum 不得包含 undefined（非法 JSON 值）`);
          continue;
        }
        if (typeof value === 'number' && !Number.isFinite(value)) {
          errors.push(`${path}.enum 项 ${formatEnumValue(value)} 不是有限数值（非法 JSON 值）`);
          continue;
        }
        const key = canonicalEnumKey(value);
        if (seen.has(key)) {
          errors.push(`${path}.enum 包含重复枚举值 ${formatEnumValue(value)}`);
        }
        seen.add(key);
        if (schema.type === 'string' && typeof value !== 'string') {
          errors.push(`${path}.enum 项 ${formatEnumValue(value)} 与声明类型 "string" 不一致`);
        } else if (schema.type === 'integer' && !Number.isInteger(value)) {
          errors.push(`${path}.enum 项 ${formatEnumValue(value)} 与声明类型 "integer" 不一致`);
        } else if (schema.type === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) {
          errors.push(`${path}.enum 项 ${formatEnumValue(value)} 与声明类型 "number" 不一致`);
        } else if (schema.type === 'boolean' && typeof value !== 'boolean') {
          errors.push(`${path}.enum 项 ${formatEnumValue(value)} 与声明类型 "boolean" 不一致`);
        } else if (schema.type === 'null' && value !== null) {
          errors.push(`${path}.enum 项 ${formatEnumValue(value)} 与声明类型 "null" 不一致`);
        } else if (schema.type === 'object' && (typeof value !== 'object' || value === null || Array.isArray(value))) {
          errors.push(`${path}.enum 项 ${formatEnumValue(value)} 与声明类型 "object" 不一致`);
        } else if (schema.type === 'array' && !Array.isArray(value)) {
          errors.push(`${path}.enum 项 ${formatEnumValue(value)} 与声明类型 "array" 不一致`);
        }
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * 校验完整的 DSH Tool 对象契约
 * @param {object} tool 
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateToolContract(tool) {
  const errors = [];

  if (!tool || typeof tool !== 'object') {
    return { valid: false, errors: ['工具必须为对象字面量'] };
  }

  // 1. name 校验
  if (!tool.name || typeof tool.name !== 'string') {
    errors.push('工具必须声明有效的 name 字符串');
  } else {
    if (!/^[a-z0-9_]+$/.test(tool.name)) {
      errors.push(`工具名称 "${tool.name}" 不符合 DSH 命名规范 (仅支持小写字母、数字与下划线)`);
    }
    if (tool.name.length < 2 || tool.name.length > 64) {
      errors.push(`工具名称 "${tool.name}" 长度必须在 2 到 64 字符之间`);
    }
  }

  // 2. description 校验
  if (!tool.description || typeof tool.description !== 'string') {
    errors.push(`工具 "${tool.name || 'unnamed'}" 缺少 description`);
  } else {
    const trimmed = tool.description.trim();
    if (trimmed.length < 8) {
      errors.push(`工具 "${tool.name}" description 太短 (${trimmed.length} 字)，难以引导 Agent 准确识别意图`);
    }
  }

  // 3. parameters JSON Schema 校验
  if (!tool.parameters || typeof tool.parameters !== 'object' || Array.isArray(tool.parameters)) {
    errors.push(`工具 "${tool.name}" 必须声明 parameters 对象`);
  } else {
    if (tool.parameters.type !== 'object') {
      errors.push(`工具 "${tool.name}" 的 parameters 根类型必须为 "object"`);
    }
    const schemaCheck = validateJsonSchema(tool.parameters, `${tool.name}.parameters`, { isRoot: true });
    if (!schemaCheck.valid) {
      errors.push(...schemaCheck.errors);
    }
  }

  // 4. output 契约校验 (DSH output 契约建议声明 schema 和 render 函数)
  if (!tool.output || typeof tool.output !== 'object') {
    errors.push(`工具 "${tool.name}" 缺少 output 契约定义 (必须声明 output { schema, render })`);
  } else {
    if (typeof tool.output.render !== 'function') {
      errors.push(`工具 "${tool.name}" 的 output 缺少 render 渲染函数`);
    }
  }

  // 5. execute 执行体与签名校验
  if (typeof tool.execute !== 'function') {
    errors.push(`工具 "${tool.name}" 必须具备可执行的 execute() 异步函数`);
  } else if (tool._source !== 'static') {
    // 静态签名防御：宿主标准契约为 execute(args, exec)。
    // 严禁将首参命名为 _toolCallId / callId 等旧式形式（会导致宿主传入的实际参数对象被误当成 callId 丢弃）。
    const fnStr = tool.execute.toString().trim();
    const paramMatch =
      fnStr.match(/^(?:async\s+)?(?:function\s*\w*\s*)?\(([^)]*)\)/) ||
      fnStr.match(/^(?:async\s+)?(\w+)\s*=>/);
    if (paramMatch) {
      const paramsList = (paramMatch[1] || '')
        .split(',')
        .map((p) => p.trim().split(/[=:\s]/)[0])
        .filter(Boolean);
      if (paramsList.length >= 2 && /^(_?toolCallId|_?callId)$/i.test(paramsList[0])) {
        errors.push(
          `工具 "${tool.name}" 的 execute 签名非法: 第一个参数声明为 "${paramsList[0]}"。宿主契约为 execute(args, exec)，首参必须接收参数对象 (args)`
        );
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
