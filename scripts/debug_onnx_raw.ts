import { pipeline, env } from '@huggingface/transformers';

async function main() {
  env.cacheDir = '/tmp/rare_onnx_debug';
  const gen = await pipeline('text-generation', 'onnx-community/SmolLM2-135M-Instruct-ONNX', {
    dtype: 'q4',
    device: 'cpu',
  });
  const prompt = '<|im_start|>system\nYou are RARE.<|im_end|>\n<|im_start|>user\nIn one sentence, what is the capital of France?<|im_end|>\n<|im_start|>assistant\n';
  const out = await gen(prompt, { max_new_tokens: 48, temperature: 0.2, do_sample: true, return_full_text: false });
  console.log('RAW TYPE:', typeof out, Array.isArray(out));
  console.log('RAW:', JSON.stringify(out).slice(0, 1200));
}
main().catch((e) => { console.error('ERR', e); process.exit(1); });
