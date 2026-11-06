import type { GptImageModel, HistoryGptImageModel } from '@/lib/models';

export type ApiUsage = {
    input_tokens_details?: {
        text_tokens?: number;
        image_tokens?: number;
    };
    output_tokens?: number;
};

export type CostDetails = {
    estimated_cost_usd: number;
    text_input_tokens: number;
    image_input_tokens: number;
    image_output_tokens: number;
};

/** USD per 1M tokens. */
export type ModelRates = {
    textInputPerMillion: number;
    imageInputPerMillion: number;
    imageOutputPerMillion: number;
};

/**
 * Standard (not Batch) Images API rates, checked on 2026-11-05.
 * https://developers.openai.com/api/docs/pricing.md
 * The three selectable models currently share the same Standard token rates.
 * GPT Image 2's $2.50 / $4 / $15 row is Batch pricing, not a cheaper Standard tier.
 * Direct Images API calls do not receive the Responses API's cached-input discount.
 * This is a local estimate, not an account balance or an authoritative invoice.
 */
const STANDARD_IMAGE_RATES: ModelRates = { textInputPerMillion: 5, imageInputPerMillion: 8, imageOutputPerMillion: 30 };

// Older rows only support the breakdown of previously stored history; no new calls use these models.
const MODEL_RATES: Record<HistoryGptImageModel, ModelRates> = {
    'gpt-image-2.5-flare': STANDARD_IMAGE_RATES,
    'gpt-image-2.5-sunburst': STANDARD_IMAGE_RATES,
    'gpt-image-2': STANDARD_IMAGE_RATES,
    'gpt-image-1.5': { textInputPerMillion: 5, imageInputPerMillion: 8, imageOutputPerMillion: 32 },
    'gpt-image-1': { textInputPerMillion: 5, imageInputPerMillion: 10, imageOutputPerMillion: 40 },
    'gpt-image-1-mini': { textInputPerMillion: 2, imageInputPerMillion: 2.5, imageOutputPerMillion: 8 }
};

export function getModelRates(model: HistoryGptImageModel): ModelRates;
export function getModelRates(model: string): ModelRates | undefined;
export function getModelRates(model: string): ModelRates | undefined {
    return Object.hasOwn(MODEL_RATES, model) ? MODEL_RATES[model as HistoryGptImageModel] : undefined;
}

export function tokensToUsd(tokens: number, perMillion: number): number {
    return (tokens * perMillion) / 1_000_000;
}

/**
 * Estimates the cost of a GPT image model API call based on token usage.
 * @param usage - The usage object from the OpenAI API response.
 * @param model - The model used.
 * @returns CostDetails object or null if usage data is invalid.
 */
export function calculateApiCost(usage: ApiUsage | undefined | null, model: GptImageModel): CostDetails | null {
    if (!usage || !usage.input_tokens_details) {
        return null;
    }

    const textInT = usage.input_tokens_details.text_tokens;
    const imgInT = usage.input_tokens_details.image_tokens;
    const imgOutT = usage.output_tokens;

    // Missing token categories are unknown, not zero. Reject malformed upstream data
    // so an incomplete response cannot silently understate a request's cost.
    if (!isTokenCount(textInT) || !isTokenCount(imgInT) || !isTokenCount(imgOutT)) {
        return null;
    }

    const rates = getModelRates(model);
    if (!rates) return null;

    const costUSD =
        tokensToUsd(textInT, rates.textInputPerMillion) +
        tokensToUsd(imgInT, rates.imageInputPerMillion) +
        tokensToUsd(imgOutT, rates.imageOutputPerMillion);

    return {
        // Preserve sub-cent precision for totals; only the UI should round for display.
        estimated_cost_usd: costUSD,
        text_input_tokens: textInT,
        image_input_tokens: imgInT,
        image_output_tokens: imgOutT
    };
}

function isTokenCount(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
