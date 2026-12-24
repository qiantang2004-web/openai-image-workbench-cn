import { calculateApiCost, getModelRates } from '../src/lib/cost-utils.ts';
import assert from 'node:assert/strict';
import test from 'node:test';

const usage = {
    input_tokens_details: { text_tokens: 1000, image_tokens: 2000 },
    output_tokens: 3000
};

test('each selectable model uses Standard Images API rates, not Batch rates', () => {
    for (const model of ['gpt-image-2.5-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2']) {
        assert.deepEqual(getModelRates(model), {
            textInputPerMillion: 5,
            imageInputPerMillion: 8,
            imageOutputPerMillion: 30
        });
        const cost = calculateApiCost(usage, model);
        assert.ok(Math.abs(cost.estimated_cost_usd - 0.111) < 1e-12);
        assert.equal(cost.text_input_tokens, 1000);
        assert.equal(cost.image_input_tokens, 2000);
        assert.equal(cost.image_output_tokens, 3000);
    }
});

test('text-only generation accepts an explicitly reported zero image input', () => {
    const cost = calculateApiCost(
        { input_tokens_details: { text_tokens: 100, image_tokens: 0 }, output_tokens: 1000 },
        'gpt-image-2'
    );
    assert.ok(Math.abs(cost.estimated_cost_usd - 0.0305) < 1e-12);
});

test('missing usage or missing token categories is unavailable rather than free', () => {
    for (const incomplete of [
        undefined,
        null,
        {},
        { output_tokens: 0 },
        { input_tokens_details: {}, output_tokens: 0 },
        { input_tokens_details: { text_tokens: 100 }, output_tokens: 1000 },
        { input_tokens_details: { image_tokens: 0 }, output_tokens: 1000 },
        { input_tokens_details: { text_tokens: 100, image_tokens: 0 } }
    ]) {
        assert.equal(calculateApiCost(incomplete, 'gpt-image-2.5-flare'), null);
    }
});

test('rejects malformed, negative, fractional, or non-finite token counts', () => {
    for (const invalid of [-1, 0.5, NaN, Infinity, '100', null, Number.MAX_SAFE_INTEGER + 1]) {
        assert.equal(calculateApiCost({ ...usage, output_tokens: invalid }, 'gpt-image-2'), null);
        assert.equal(
            calculateApiCost(
                { ...usage, input_tokens_details: { ...usage.input_tokens_details, text_tokens: invalid } },
                'gpt-image-2'
            ),
            null
        );
        assert.equal(
            calculateApiCost(
                { ...usage, input_tokens_details: { ...usage.input_tokens_details, image_tokens: invalid } },
                'gpt-image-2'
            ),
            null
        );
    }
});

test('unknown models never inherit another model price or object prototype', () => {
    for (const model of ['future-image-model', 'toString', '__proto__']) {
        assert.equal(getModelRates(model), undefined);
        assert.equal(calculateApiCost(usage, model), null);
    }
});

test('keeps tiny positive charges so accumulated history is not rounded down to free', () => {
    const cost = calculateApiCost(
        { input_tokens_details: { text_tokens: 1, image_tokens: 0 }, output_tokens: 0 },
        'gpt-image-2'
    );
    assert.equal(cost.estimated_cost_usd, 0.000005);
});

test('cached token hints do not apply a discount to direct Images API requests', () => {
    const cached = { ...usage, input_tokens_details: { ...usage.input_tokens_details, cached_tokens: 3000 } };
    assert.deepEqual(calculateApiCost(cached, 'gpt-image-2'), calculateApiCost(usage, 'gpt-image-2'));
});
