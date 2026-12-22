/**
 * Every provider the app can connect to, apart from Claude, which has its own adapter.
 *
 * Addresses come from models.dev and each provider's documentation. The free
 * offers were last checked on 19 December 2026. They change often, so run
 * `npm run providers` to see which addresses still answer.
 */

/** What using it costs: `none` needs no account, `free` and `trial` need one. */
export type Access = "local" | "none" | "free" | "trial" | "paid";

export interface CatalogEntry {
  id: string;
  name: string;
  /** Up to and including the version. `{NAME}` is filled from the setting of that name. */
  baseURL: string;
  access: Access;
  /** Where the key is read from if the user hasn't saved one. */
  keyEnv: string;
  /** Where to get a key or read more. */
  docs: string;
  note?: string;
  /** A model to offer first, when the provider has one that picks for you. */
  suggest?: string;
  kind: "openai" | "ollama" | "anthropic";
  /** How a key is checked where the model list is public. Without it, listing the models checks the key. */
  keyCheck?: KeyCheck;
}

/**
 * A path to read that refuses a wrong key, `chat` for a chat request with no messages and an
 * unknown model, which is refused before anything runs, or `first-task` where nothing checks a
 * key without spending.
 */
export type KeyCheck = `/${string}` | "chat" | "first-task";

const hosted = (
  id: string, name: string, baseURL: string, keyEnv: string, docs: string, access: Access, note?: string,
): CatalogEntry => ({ id, name, baseURL, keyEnv, docs, access, kind: "openai", ...(note === undefined ? {} : { note }) });

const local = (id: string, name: string, port: string, docs: string, note: string): CatalogEntry =>
  ({ ...hosted(id, name, `http://127.0.0.1:${port}`, `${id.toUpperCase().replaceAll("-", "_")}_API_KEY`, docs, "local", note) });

export const CATALOG: readonly CatalogEntry[] = [
  // On this computer.
  { ...local("ollama", "Ollama", "11434", "https://ollama.com", "Runs models on this computer. Nothing leaves it."), kind: "ollama" },
  local("lm-studio", "LM Studio", "1234/v1", "https://lmstudio.ai", "Start its local server first."),
  local("llama-cpp", "llama.cpp", "8080/v1", "https://github.com/ggml-org/llama.cpp", "Start llama-server with --jinja first."),
  local("jan", "Jan", "1337/v1", "https://jan.ai", "Turn on its local API server first."),
  local("vllm", "vLLM", "8000/v1", "https://docs.vllm.ai", "Start its server with tool calling on first."),
  local("docker-models", "Docker Model Runner", "12434/engines/v1", "https://docs.docker.com/ai/model-runner/", "Turn on host access in Docker first."),

  // No account needed.
  { ...hosted("kilo", "Kilo Gateway", "https://api.kilo.ai/api/gateway", "KILO_API_KEY", "https://kilo.ai/docs/gateway/authentication", "none", "Works without an account, with a shared limit per network. Free models may log your prompts."), suggest: "kilo-auto/free", keyCheck: "chat" },

  // Free models with a free account.
  { ...hosted("openrouter", "OpenRouter", "https://openrouter.ai/api/v1", "OPENROUTER_API_KEY", "https://openrouter.ai/keys", "free", "Free models: 50 requests a day, 20 a minute."), suggest: "openrouter/free", keyCheck: "/key" },
  hosted("groq", "Groq", "https://api.groq.com/openai/v1", "GROQ_API_KEY", "https://console.groq.com/keys", "free", "1,000 requests and 200,000 tokens a day per model. Long files can hit its per-minute limit."),
  hosted("cloudflare-workers-ai", "Cloudflare Workers AI", "https://api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/ai/v1", "CLOUDFLARE_API_KEY", "https://developers.cloudflare.com/workers-ai/", "free", "10,000 Neurons a day, about 147,000 output tokens on gpt-oss-120b."),
  { ...hosted("nvidia", "NVIDIA", "https://integrate.api.nvidia.com/v1", "NVIDIA_API_KEY", "https://build.nvidia.com", "free", "Free endpoints for prototyping, up to 40 requests a minute."), keyCheck: "first-task" },
  hosted("cohere", "Cohere", "https://api.cohere.ai/compatibility/v1", "COHERE_API_KEY", "https://dashboard.cohere.com/api-keys", "free", "Trial key: 1,000 requests a month. Not for commercial use."),
  hosted("zai", "Z.ai", "https://api.z.ai/api/paas/v4", "ZAI_API_KEY", "https://docs.z.ai", "free", "GLM-4.7-Flash and GLM-4.5-Flash are free."),
  { ...hosted("llm7", "LLM7", "https://api.llm7.io/v1", "LLM7_API_KEY", "https://llm7.io", "free", "A small hourly allowance, even without a key."), keyCheck: "first-task" },
  hosted("poolside", "Poolside", "https://inference.poolside.ai/v1", "POOLSIDE_API_KEY", "https://platform.poolside.ai", "free", "Its Laguna coding models are listed at no cost."),
  hosted("reflection", "Reflection AI", "https://api.reflection.ai/openai/v1", "REFLECTION_API_KEY", "https://developers.reflection.ai/models", "free", "Its Beam model is listed at no cost."),
  { ...hosted("nous", "Nous Portal", "https://inference-api.nousresearch.com/v1", "NOUS_API_KEY", "https://portal.nousresearch.com", "free", "Has a few free models among paid ones."), keyCheck: "first-task" },
  hosted("requesty", "Requesty", "https://router.requesty.ai/v1", "REQUESTY_API_KEY", "https://requesty.ai/solution/llm-routing/models", "free", "Has a few free models among paid ones."),
  hosted("vercel", "Vercel AI Gateway", "https://ai-gateway.vercel.sh/v1", "AI_GATEWAY_API_KEY", "https://vercel.com/docs/ai-gateway", "free", "Monthly free credit on some models. May ask for a payment method."),
  { ...hosted("sambanova", "SambaNova", "https://api.sambanova.ai/v1", "SAMBANOVA_API_KEY", "https://docs.sambanova.ai/cloud/docs/get-started/supported-models", "free", "Documents a free tier, but new accounts may be asked to buy credit."), keyCheck: "first-task" },
  { ...hosted("aihubmix", "AIHubMix", "https://aihubmix.com/v1", "AIHUBMIX_API_KEY", "https://docs.aihubmix.com", "free", "Has models ending in -free."), keyCheck: "chat" },
  { ...hosted("orcarouter", "OrcaRouter", "https://api.orcarouter.ai/v1", "ORCAROUTER_API_KEY", "https://docs.orcarouter.ai", "free", "Has a few free models among paid ones."), keyCheck: "chat" },
  { ...hosted("zenmux", "ZenMux", "https://zenmux.ai/api/v1", "ZENMUX_API_KEY", "https://docs.zenmux.ai", "free", "Has models ending in -free."), keyCheck: "first-task" },
  hosted("agnes", "Agnes AI", "https://apihub.agnes-ai.com/v1", "AGNES_API_KEY", "https://agnes-ai.com/en/docs/overview", "free", "Its Flash models are listed at no cost."),
  hosted("zhipuai", "Zhipu AI (China)", "https://open.bigmodel.cn/api/paas/v4", "ZHIPU_API_KEY", "https://docs.bigmodel.cn/cn/guide/start/pricing", "free", "GLM Flash models are free. May need a Chinese phone number."),
  { ...hosted("modelscope", "ModelScope (China)", "https://api-inference.modelscope.cn/v1", "MODELSCOPE_API_KEY", "https://modelscope.cn/docs/model-service/API-Inference/intro", "free", "Open models are listed at no cost. May need a Chinese account."), keyCheck: "first-task" },
  hosted("siliconflow-cn", "SiliconFlow (China)", "https://api.siliconflow.cn/v1", "SILICONFLOW_CN_API_KEY", "https://cloud.siliconflow.cn/models", "free", "A few small Qwen models are free. May need a Chinese phone number."),
  hosted("sensenova", "SenseNova (China)", "https://token.sensenova.cn/v1", "SENSENOVA_API_KEY", "https://platform.sensenova.cn/docs", "free", "Some models are listed at no cost. May need a Chinese account."),

  // Trial credit, then paid.
  hosted("amd-tokenlab", "AMD Token Lab", "https://api.tokenlab.amd.com/v1", "AMD_TOKENLAB_API_KEY", "https://notebooks.amd.com/tokenlab", "trial", "Starter points for 30 days."),
  hosted("alibaba", "Alibaba Model Studio", "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", "DASHSCOPE_API_KEY", "https://www.alibabacloud.com/help/en/model-studio/models", "trial", "About 1 million tokens per model for 90 days."),
  hosted("fireworks-ai", "Fireworks AI", "https://api.fireworks.ai/inference/v1", "FIREWORKS_API_KEY", "https://fireworks.ai/docs", "trial", "$1 of credit."),
  { ...hosted("publicai", "Public AI", "https://api.publicai.co/v1", "PUBLICAI_API_KEY", "https://platform.publicai.co", "trial", "$2 of credit."), keyCheck: "chat" },
  { ...hosted("ai21", "AI21", "https://api.ai21.com/studio/v1", "AI21_API_KEY", "https://studio.ai21.com", "trial", "Trial credit for new accounts."), keyCheck: "chat" },
  hosted("cerebras", "Cerebras", "https://api.cerebras.ai/v1", "CEREBRAS_API_KEY", "https://inference-docs.cerebras.ai/models/overview", "trial", "$5 for 30 days, after adding a card."),
  hosted("nebius", "Nebius Token Factory", "https://api.tokenfactory.nebius.com/v1", "NEBIUS_API_KEY", "https://docs.tokenfactory.nebius.com", "trial", "$1 for 30 days, after adding a card."),
  hosted("scaleway", "Scaleway", "https://api.scaleway.ai/v1", "SCALEWAY_API_KEY", "https://www.scaleway.com/en/docs/generative-apis", "trial", "1 million tokens, after adding a card."),

  // Paid.
  hosted("ovhcloud", "OVHcloud AI Endpoints", "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1", "OVHCLOUD_API_KEY", "https://www.ovhcloud.com/en/public-cloud/ai-endpoints/", "paid", "Allows one request per model without a key."),
  { ...hosted("ollama-cloud", "Ollama Cloud", "https://ollama.com/v1", "OLLAMA_API_KEY", "https://docs.ollama.com/cloud", "paid"), keyCheck: "chat" },
  hosted("mistral", "Mistral", "https://api.mistral.ai/v1", "MISTRAL_API_KEY", "https://docs.mistral.ai/getting-started/models", "paid"),
  { ...hosted("huggingface", "Hugging Face", "https://router.huggingface.co/v1", "HF_TOKEN", "https://huggingface.co/docs/inference-providers", "paid"), keyCheck: "chat" },
  hosted("togetherai", "Together AI", "https://api.together.xyz/v1", "TOGETHER_API_KEY", "https://docs.together.ai/docs/serverless-models", "paid"),
  hosted("deepinfra", "DeepInfra", "https://api.deepinfra.com/v1/openai", "DEEPINFRA_API_KEY", "https://deepinfra.com/models", "paid"),
  { ...hosted("novita-ai", "Novita AI", "https://api.novita.ai/openai", "NOVITA_API_KEY", "https://novita.ai/docs/guides/introduction", "paid"), keyCheck: "chat" },
  hosted("baseten", "Baseten", "https://inference.baseten.co/v1", "BASETEN_API_KEY", "https://docs.baseten.co/inference/model-apis/overview", "paid"),
  hosted("chutes", "Chutes", "https://llm.chutes.ai/v1", "CHUTES_API_KEY", "https://chutes.ai", "paid"),
  { ...hosted("venice", "Venice AI", "https://api.venice.ai/api/v1", "VENICE_API_KEY", "https://docs.venice.ai", "paid"), keyCheck: "chat" },
  hosted("deepseek", "DeepSeek", "https://api.deepseek.com", "DEEPSEEK_API_KEY", "https://api-docs.deepseek.com/quick_start/pricing", "paid"),
  hosted("moonshotai", "Moonshot AI", "https://api.moonshot.ai/v1", "MOONSHOT_API_KEY", "https://platform.kimi.ai/docs/api/chat", "paid"),
  hosted("minimax", "MiniMax", "https://api.minimax.io/v1", "MINIMAX_API_KEY", "https://platform.minimax.io/docs/guides/quickstart", "paid"),
  hosted("stepfun-ai", "StepFun", "https://api.stepfun.ai/v1", "STEPFUN_API_KEY", "https://platform.stepfun.ai/docs/en/overview/concept", "paid"),
  hosted("siliconflow", "SiliconFlow", "https://api.siliconflow.com/v1", "SILICONFLOW_API_KEY", "https://cloud.siliconflow.com/models", "paid"),
  hosted("upstage", "Upstage", "https://api.upstage.ai/v1/solar", "UPSTAGE_API_KEY", "https://developers.upstage.ai/docs/apis/chat", "paid"),
  { ...hosted("inception", "Inception Labs", "https://api.inceptionlabs.ai/v1", "INCEPTION_API_KEY", "https://docs.inceptionlabs.ai/get-started/models", "paid"), keyCheck: "first-task" },
  hosted("arcee", "Arcee AI", "https://api.arcee.ai/api/v1", "ARCEE_API_KEY", "https://docs.arcee.ai", "paid"),
  { ...hosted("friendli", "Friendli", "https://api.friendli.ai/serverless/v1", "FRIENDLI_TOKEN", "https://friendli.ai/docs/guides/serverless_endpoints/introduction", "paid"), keyCheck: "chat" },
  hosted("crusoe", "Crusoe", "https://api.inference.crusoecloud.com/v1", "CRUSOE_API_KEY", "https://docs.crusoe.ai/serverless-inference/overview/index.html", "paid"),
  hosted("digitalocean", "DigitalOcean", "https://inference.do-ai.run/v1", "DIGITALOCEAN_ACCESS_TOKEN", "https://docs.digitalocean.com/products/gradient-ai-platform/details/models", "paid"),
  { ...hosted("vultr", "Vultr", "https://api.vultrinference.com/v1", "VULTR_API_KEY", "https://api.vultrinference.com", "paid"), keyCheck: "chat" },
  hosted("hetzner", "Hetzner", "https://inference.hetzner.com/v1", "HETZNER_API_KEY", "https://docs.hetzner.com/ai/inference-api/overview", "paid"),
  hosted("stackit", "STACKIT", "https://api.openai-compat.model-serving.eu01.onstackit.cloud/v1", "STACKIT_API_KEY", "https://docs.stackit.cloud/products/data-and-ai/ai-model-serving/basics/available-shared-models", "paid"),
  hosted("ionos", "IONOS AI Model Hub", "https://openai.inference.de-txl.ionos.com/v1", "IONOS_API_TOKEN", "https://docs.ionos.com/cloud/ai/ai-model-hub", "paid"),
  { ...hosted("berget", "Berget AI", "https://api.berget.ai/v1", "BERGET_API_KEY", "https://api.berget.ai", "paid"), keyCheck: "chat" },
  hosted("evroc", "evroc", "https://models.think.evroc.com/v1", "EVROC_API_KEY", "https://docs.evroc.com/products/think/think.html", "paid"),
  hosted("regolo-ai", "Regolo AI", "https://api.regolo.ai/v1", "REGOLO_API_KEY", "https://docs.regolo.ai", "paid"),
  { ...hosted("cortecs", "Cortecs", "https://api.cortecs.ai/v1", "CORTECS_API_KEY", "https://cortecs.ai", "paid"), keyCheck: "chat" },
  hosted("greenpt", "GreenPT", "https://api.greenpt.ai/v1", "GREENPT_API_KEY", "https://docs.greenpt.ai", "paid"),
  { ...hosted("tinfoil", "Tinfoil", "https://inference.tinfoil.sh/v1", "TINFOIL_API_KEY", "https://docs.tinfoil.sh", "paid"), keyCheck: "first-task" },
  { ...hosted("phala", "Phala", "https://inference.phala.com/v1", "PHALA_AI_API_KEY", "https://docs.phala.com/phala-cloud/confidential-ai/confidential-model/confidential-ai-api", "paid"), keyCheck: "chat" },
  { ...hosted("nearai", "NEAR AI Cloud", "https://cloud-api.near.ai/v1", "NEARAI_API_KEY", "https://docs.near.ai", "paid"), keyCheck: "chat" },
  { ...hosted("synthetic", "Synthetic", "https://api.synthetic.new/openai/v1", "SYNTHETIC_API_KEY", "https://synthetic.new/pricing", "paid"), keyCheck: "chat" },
  { ...hosted("nano-gpt", "NanoGPT", "https://nano-gpt.com/api/v1", "NANO_GPT_API_KEY", "https://docs.nano-gpt.com", "paid"), keyCheck: "chat" },
  { ...hosted("poe", "Poe", "https://api.poe.com/v1", "POE_API_KEY", "https://creator.poe.com/docs/external-applications/openai-compatible-api", "paid"), keyCheck: "chat" },
  { ...hosted("helicone", "Helicone", "https://ai-gateway.helicone.ai/v1", "HELICONE_API_KEY", "https://helicone.ai/models", "paid"), keyCheck: "chat" },
  hosted("llmgateway", "LLM Gateway", "https://api.llmgateway.io/v1", "LLMGATEWAY_API_KEY", "https://llmgateway.io/docs", "paid"),
  { ...hosted("fastrouter", "FastRouter", "https://go.fastrouter.ai/api/v1", "FASTROUTER_API_KEY", "https://fastrouter.ai/models", "paid"), keyCheck: "chat" },
  hosted("edenai", "Eden AI", "https://api.edenai.run/v3", "EDENAI_API_KEY", "https://docs.edenai.co", "paid"),
  { ...hosted("aimlapi", "AI/ML API", "https://api.aimlapi.com/v1", "AIMLAPI_API_KEY", "https://docs.aimlapi.com", "paid"), keyCheck: "chat" },
  { ...hosted("abacus", "Abacus AI", "https://routellm.abacus.ai/v1", "ABACUS_API_KEY", "https://abacus.ai/help/api", "paid"), keyCheck: "chat" },
  hosted("io-net", "io.net", "https://api.intelligence.io.solutions/api/v1", "IOINTELLIGENCE_API_KEY", "https://io.net/docs/guides/intelligence/io-intelligence", "paid"),
  hosted("inference", "Inference.net", "https://api.inference.net/v1", "INFERENCE_API_KEY", "https://inference.net/models", "paid"),
  hosted("wandb", "CoreWeave Inference", "https://api.inference.wandb.ai/v1", "WANDB_API_KEY", "https://docs.coreweave.com/products/inference/serverless", "paid"),
  hosted("morph", "Morph", "https://api.morphllm.com/v1", "MORPH_API_KEY", "https://docs.morphllm.com/introduction", "paid"),
  hosted("sarvam", "Sarvam AI", "https://api.sarvam.ai/v2", "SARVAM_API_KEY", "https://docs.sarvam.ai/api/token-factory/models", "paid"),
  hosted("sakana", "Sakana AI", "https://api.sakana.ai/v1", "SAKANA_API_KEY", "https://console.sakana.ai/models", "paid"),
  hosted("longcat", "LongCat", "https://api.longcat.chat/openai", "LONGCAT_API_KEY", "https://longcat.chat/platform/docs", "paid"),
  hosted("doubleword", "Doubleword", "https://api.doubleword.ai/v1", "DOUBLEWORD_API_KEY", "https://docs.doubleword.ai/inference-api/models", "paid"),
  hosted("gmicloud", "GMI Cloud", "https://api.gmi-serving.com/v1", "GMICLOUD_API_KEY", "https://docs.gmicloud.ai/inference-engine/api-reference/llm-api-reference", "paid"),
  hosted("prime", "Prime Inference", "https://api.pinference.ai/api/v1", "PRIME_API_KEY", "https://docs.primeintellect.ai/inference/overview", "paid"),
  hosted("neuralwatt", "Neuralwatt", "https://api.neuralwatt.com/v1", "NEURALWATT_API_KEY", "https://portal.neuralwatt.com/docs", "paid"),
  hosted("nscale", "Nscale", "https://inference.api.nscale.com/v1", "NSCALE_SERVICE_TOKEN", "https://docs.nscale.com", "paid"),
  hosted("parasail", "Parasail", "https://api.parasail.io/v1", "PARASAIL_API_KEY", "https://docs.parasail.io", "paid"),
  hosted("reka", "Reka", "https://api.reka.ai/v1", "REKA_API_KEY", "https://docs.reka.ai", "paid"),
  hosted("writer", "Writer", "https://api.writer.com/v1", "WRITER_API_KEY", "https://dev.writer.com", "paid"),
  hosted("arliai", "Arli AI", "https://api.arliai.com/v1", "ARLIAI_API_KEY", "https://www.arliai.com", "paid"),
  hosted("xiaomi", "Xiaomi", "https://api.xiaomimimo.com/v1", "XIAOMI_API_KEY", "https://platform.xiaomimimo.com/#/docs", "paid"),
  hosted("lyceum", "Lyceum", "https://api.lyceum.technology/openai/v1", "LYCEUM_API_KEY", "https://docs.lyceum.technology/docs/inference/serverless", "paid"),
  hosted("verda", "Verda", "https://inference.verda.com/v1", "VERDA_INFERENCE_API_KEY", "https://docs.verda.com/inference/quickstart", "paid"),
  hosted("tensorx", "TensorX", "https://api.tensorx.ai/v1", "TENSORX_API_KEY", "https://docs.tensorx.ai", "paid"),
];

/** Claude, through Anthropic's own API. Kept apart because it needs its own adapter. */
export const CLAUDE: CatalogEntry = {
  id: "anthropic", name: "Claude", baseURL: "https://api.anthropic.com/v1", access: "paid", kind: "anthropic",
  keyEnv: "ANTHROPIC_API_KEY", docs: "https://platform.claude.com/settings/keys", suggest: "claude-opus-5-5",
  note: "Needs an API key. A Claude subscription doesn't include one.",
};

/** The settings a provider's address needs, such as an account ID. */
export const settingsFor = (entry: CatalogEntry): string[] =>
  [...entry.baseURL.matchAll(/\{(\w+)\}/g)].map((match) => match[1] as string);

export const needsKey = (entry: CatalogEntry): boolean =>
  entry.access !== "local" && entry.access !== "none" && entry.id !== "llm7";
