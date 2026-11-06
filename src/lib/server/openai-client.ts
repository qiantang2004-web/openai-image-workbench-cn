import OpenAI from 'openai';
import { openAIConfigStore, type OpenAIConfigStore } from './config-store.ts';

export async function isOpenAIConfigured(store: OpenAIConfigStore = openAIConfigStore): Promise<boolean> {
    return (await store.status()).configured;
}

/** Importing a route does not require an API key. No automatic paid retries. */
export async function createOpenAIClient(store: OpenAIConfigStore = openAIConfigStore): Promise<OpenAI | undefined> {
    const { apiKey } = await store.resolve();
    if (!apiKey) return undefined;
    return new OpenAI({
        apiKey,
        baseURL: 'https://api.openai.com/v1',
        maxRetries: 0
    });
}
