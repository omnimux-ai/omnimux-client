import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  POINTS_REFERENCE_SECONDS,
  PRICE_COMPARISON_UNAVAILABLE,
  USD_TO_POINTS_RATE,
  describeModelBilling,
  estimatePointsFromGateway,
  gatewayBillingMode,
  gatewayPricingBlock,
  gatewayUnitPriceUsd,
  resolveBillingQuote,
} from './pricing-calculator.js'
import { resolveReadOnlySnapshot } from './cloud/current.js'
import { findSnapshotModel } from './cloud/view.js'

/**
 * P1b: every number below is derived from the bundled gateway snapshot. There is
 * no local price table left to compare against, so the tests assert the
 * derivation itself (unit price x group ratio) rather than a copied constant,
 * plus the literal value the gateway currently publishes as a drift alarm.
 */
const snapshot = resolveReadOnlySnapshot().snapshot

/** @param {string} id */
function modelOf(id) {
  const model = findSnapshotModel(snapshot, id)
  assert.ok(model, `model ${id} must exist in the bundled gateway snapshot`)
  return model
}

describe('OmniMux Pricing Calculator Engine', () => {
  it('enforces 1 USD = 10 Points conversion rate', () => {
    assert.equal(USD_TO_POINTS_RATE, 10)
    assert.equal(POINTS_REFERENCE_SECONDS, 5)
  })

  it('accurately calculates per-second video generation costs', () => {
    // seedance-2-0 在快照里是 0.0971 USD/秒、default 倍率 1。
    const model = modelOf('seedance-2-0')
    assert.equal(gatewayBillingMode(model), 'per_second')
    const unit = gatewayUnitPriceUsd(model)
    assert.equal(unit, 0.0971)

    const points = estimatePointsFromGateway({ billing: model.billing, billingMode: 'per_second', groupRatio: 1 })
    assert.equal(points, 4.86)
    assert.equal(points, Math.round(unit * 1 * POINTS_REFERENCE_SECONDS * USD_TO_POINTS_RATE * 100) / 100)

    // A longer package scales linearly, and the reference window is a comparison
    // baseline rather than a product rule.
    const tenSeconds = estimatePointsFromGateway({
      billing: model.billing, billingMode: 'per_second', groupRatio: 1, baselineSeconds: 10,
    })
    assert.equal(tenSeconds, 9.71)

    // The 0.8 USD/秒 seedance-2-5 line costs 40 points per 5-second package.
    const premium = modelOf('seedance-2-5')
    assert.equal(
      estimatePointsFromGateway({ billing: premium.billing, billingMode: 'per_second', groupRatio: 1 }),
      40,
    )
  })

  it('accurately calculates per-task package costs', () => {
    // suno 只公布 model_price + quota_type=1（按次固定价）。
    const suno = modelOf('suno')
    assert.equal(gatewayBillingMode(suno), 'per_task')
    assert.equal(
      estimatePointsFromGateway({ billing: suno.billing, billingMode: 'per_task', groupRatio: 1 }),
      0.76,
    )

    // 词元计费没有固定套餐，必须报「无法比对」而不是编一个数字。
    const chat = modelOf('gemini-3.8-flash')
    assert.equal(gatewayBillingMode(chat), 'per_token')
    assert.equal(estimatePointsFromGateway({ billing: chat.billing, billingMode: 'per_token', groupRatio: 1 }), null)
  })

  it('takes channel group discount or multiplier ratios into account', () => {
    const model = modelOf('seedance-2-5')
    const base = estimatePointsFromGateway({ billing: model.billing, billingMode: 'per_second', groupRatio: 1 })
    assert.equal(base, 40)
    assert.equal(
      estimatePointsFromGateway({ billing: model.billing, billingMode: 'per_second', groupRatio: 0.5 }),
      base / 2,
    )
    assert.equal(
      estimatePointsFromGateway({ billing: model.billing, billingMode: 'per_second', groupRatio: 2 }),
      base * 2,
    )

    const block = gatewayPricingBlock(model, snapshot.groups.ratio['seedance-2-5-480p'])
    assert.equal(block.groupRatio, 0.16912)
    assert.equal(block.pointsEstimate, 6.76)
    assert.equal(block.unitPriceUsd, 0.8)
    assert.equal(block.pointsNote, undefined)
  })

  it('generates natural language billing descriptions for Agent perception', () => {
    const perSecond = describeModelBilling('seedance-2-0')
    assert.match(perSecond, /按秒计费/)
    assert.match(perSecond, /0\.0971 USD\/秒/)
    assert.match(perSecond, /4\.86 积分\/5秒/)

    // 线路写法优先用该线路的倍率。
    const discounted = describeModelBilling('seedance-2-5@seedance-2-5-480p')
    assert.match(discounted, /seedance-2-5-480p/)
    assert.match(discounted, /6\.76 积分\/5秒/)

    const perTask = describeModelBilling('suno')
    assert.match(perTask, /按次计费/)
    assert.match(perTask, /0\.76 积分\/次/)

    // 表达式计费 / 词元计费只给原因，不给数字。
    for (const id of ['gpt-image-2.5', 'gemini-3.8-flash']) {
      const text = describeModelBilling(id)
      assert.match(text, /无法/, id)
      assert.equal(/\d+\.\d+ 积分/.test(text), false, `${id} must not quote a fabricated price`)
    }

    // 网关不售的型号没有计费描述。
    assert.equal(describeModelBilling('seedream-5-0-pro'), null)
  })

  it('marks expression-billed lines as uncomparable instead of guessing', () => {
    const image = modelOf('gpt-image-2.5')
    const block = gatewayPricingBlock(image, 1)
    assert.equal(block.billingMode, 'per_task')
    assert.equal(block.unitPriceUsd, 0.013072)
    assert.equal(image.billing.expr, 'tier("image", fixed(0.013072)) * image_count')
    assert.equal(block.pointsEstimate, null)
    assert.equal(block.pointsNote, PRICE_COMPARISON_UNAVAILABLE.EXPR)

    const chat = gatewayPricingBlock(modelOf('gemini-3.8-flash'), 1)
    assert.equal(chat.pointsEstimate, null)
    assert.equal(chat.pointsNote, PRICE_COMPARISON_UNAVAILABLE.EXPR)
  })

  it('resolves all 5 structured billing_quote kinds, dimensions, group fallbacks, and fixed(0)', () => {
    const fixedZero = {
      id: 'm-zero',
      billing: { modelPrice: 0, expr: 'tier("req", fixed(0))' },
      billingQuote: { kind: 'fixed', unit: 'request', base_usd: 0, groups: { default: { ratio: 1, unit_usd: 0 } } },
    }
    const zeroBlock = gatewayPricingBlock(fixedZero, 1, { wireGroup: 'default' })
    assert.equal(zeroBlock.billingMode, 'per_task')
    assert.equal(zeroBlock.pointsEstimate, 0)
    assert.equal(zeroBlock.pointsNote, undefined)

    const fixedFallback = {
      id: 'm-fixed',
      billingQuote: { kind: 'fixed', unit: 'request', base_usd: 0.01 },
    }
    assert.equal(gatewayPricingBlock(fixedFallback, 0.5, { wireGroup: 'missing' }).pointsEstimate, 0.05)

    const linearImg = {
      id: 'muse-image',
      billingQuote: { kind: 'linear', unit: 'image', quantity_field: 'image_count', base_usd: 0.005147, groups: { pool: { ratio: 0.285714, unit_usd: 0.001470569958 } } },
    }
    const imgBlock = gatewayPricingBlock(linearImg, 0.285714, { wireGroup: 'pool' })
    assert.equal(imgBlock.billingMode, 'per_task')
    assert.equal(imgBlock.pointsEstimate, 0.01)

    const tieredModel = {
      id: 'gpt-image-2.6',
      defaultGroup: 'default',
      billingQuote: {
        kind: 'tiered',
        unit: 'image',
        dimensions: ['resolution'],
        tiers: [
          { tier: '1k', when: { resolution: '1K' }, base_usd: 0.011 },
          { tier: '2k', when: { resolution: '2K' }, base_usd: 0.039 },
          { tier: '4k', when: { resolution: '4K' }, base_usd: 0.052 },
        ],
        groups: {
          default: {
            ratio: 1,
            tiers: [
              { tier: '1k', when: { resolution: '1K' }, unit_usd: 0.011 },
              { tier: '2k', when: { resolution: '2K' }, unit_usd: 0.039 },
              { tier: '4k', when: { resolution: '4K' }, unit_usd: 0.052 },
            ],
          },
        },
      },
    }
    const rangeBlock = gatewayPricingBlock(tieredModel, 1, { wireGroup: 'default' })
    assert.equal(rangeBlock.billingMode, 'per_task')
    assert.equal(rangeBlock.pointsEstimate, null)
    assert.deepEqual(rangeBlock.pointsRange, { min: 0.11, max: 0.52 })
    assert.equal(rangeBlock.pointsNote, '≈0.11–0.52 积分')
    const matchedBlock = gatewayPricingBlock(tieredModel, 1, { wireGroup: 'default', dimensions: { resolution: '2k' } })
    assert.equal(matchedBlock.pointsEstimate, 0.39)
    assert.equal(matchedBlock.pointsNote, undefined)

    const tokenBoth = {
      id: 'gemini-4-neon',
      defaultGroup: 'gemini-4-multimodal',
      billingQuote: {
        kind: 'token', unit: '1m_tokens',
        token_rates: { input_usd_per_1m: 3, output_usd_per_1m: 15 },
        groups: { 'gemini-4-multimodal': { ratio: 1, token_rates: { input_usd_per_1m: 3, output_usd_per_1m: 15 } } },
      },
    }
    const tokenBlock = gatewayPricingBlock(tokenBoth, 1, { wireGroup: 'gemini-4-multimodal' })
    assert.equal(tokenBlock.billingMode, 'per_token')
    assert.equal(tokenBlock.pointsEstimate, null)
    assert.equal(tokenBlock.pointsNote, '按词元计费，输入 $3 / 输出 $15 / 1M')

    const tokenInputOnly = {
      id: 'seed-tts-3.0',
      billingQuote: {
        kind: 'token', unit: '1m_tokens',
        token_rates: { input_usd_per_1m: 22.058824 },
        groups: { default: { ratio: 1, token_rates: { input_usd_per_1m: 22.058824 } } },
      },
    }
    assert.equal(gatewayBillingMode(tokenInputOnly), 'per_token')
    assert.equal(resolveBillingQuote(tokenInputOnly.billingQuote, { wireGroup: 'default' }).pointsNote, '按词元计费，输入 $22.058824 / 1M')

    const dynamicModel = {
      id: 'deepseek-flash',
      contract: { billing: { unit: 'per_token' } },
      billingQuote: { kind: 'dynamic', groups: { default: { ratio: 1 } } },
    }
    const dynBlock = gatewayPricingBlock(dynamicModel, 1, { wireGroup: 'default' })
    assert.equal(dynBlock.billingMode, 'per_token')
    assert.equal(dynBlock.pointsEstimate, null)
    assert.equal(dynBlock.pointsNote, PRICE_COMPARISON_UNAVAILABLE.DYNAMIC)

    const quoteSnapshot = {
      groups: { ratio: { default: 1, vip: 0.5, 'gemini-4-multimodal': 1 } },
      models: [{
        ...tieredModel,
        billingQuote: {
          ...tieredModel.billingQuote,
          groups: {
            ...tieredModel.billingQuote.groups,
            vip: {
              ratio: 0.5,
              tiers: [
                { tier: '1k', when: { resolution: '1K' }, unit_usd: 0.0055 },
                { tier: '2k', when: { resolution: '2K' }, unit_usd: 0.0195 },
                { tier: '4k', when: { resolution: '4K' }, unit_usd: 0.026 },
              ],
            },
          },
        },
      }, tokenBoth, dynamicModel],
    }
    assert.match(describeModelBilling('gpt-image-2.6', undefined, { snapshot: quoteSnapshot }), /0\.11–0\.52 积分\/张/)
    assert.match(describeModelBilling('gpt-image-2.6', undefined, { snapshot: quoteSnapshot, dimensions: { resolution: '2K' } }), /0\.39 积分\/张/)
    assert.equal(
      describeModelBilling('gpt-image-2.6@vip', undefined, { snapshot: quoteSnapshot, dimensions: { resolution: '2K' } }),
      '按张计费，网关单价 0.039 USD/张，线路「vip」分组倍率 ×0.5 ≈ 0.2 积分/张',
    )
    assert.match(describeModelBilling('gemini-4-neon', undefined, { snapshot: quoteSnapshot }), /输入 \$3 \/ 输出 \$15 \/ 1M/)
    assert.match(describeModelBilling('deepseek-flash', undefined, { snapshot: quoteSnapshot }), /动态表达式计价/)

    // Negative ratios or negative unit values fail closed in resolveBillingQuote and gatewayPricingBlock.
    const negFixed = resolveBillingQuote({ kind: 'fixed', unit: 'request', base_usd: 0.5 }, { groupRatio: -1 })
    assert.equal(negFixed.pointsEstimate, null)
    assert.equal(negFixed.pointsNote, PRICE_COMPARISON_UNAVAILABLE.MISSING)
    const negBlock = gatewayPricingBlock({ id: 'neg', billingQuote: { kind: 'fixed', unit: 'request', base_usd: 0.5, groups: { bad: { ratio: 1, unit_usd: 0.5 } } } }, -1, { wireGroup: 'bad' })
    assert.equal(negBlock.pointsEstimate, null)
    assert.equal(negBlock.pointsNote, PRICE_COMPARISON_UNAVAILABLE.MISSING)
    const negToken = resolveBillingQuote(tokenBoth.billingQuote, { wireGroup: 'gemini-4-multimodal', groupRatio: -0.5 })
    assert.equal(negToken.tokenRates, undefined)
    assert.equal(negToken.pointsNote, PRICE_COMPARISON_UNAVAILABLE.MISSING)
    const negTier = resolveBillingQuote(tieredModel.billingQuote, { wireGroup: 'default', groupRatio: -1 })
    assert.equal(negTier.pointsEstimate, null)
    assert.equal(negTier.pointsNote, PRICE_COMPARISON_UNAVAILABLE.MISSING)
  })
})
