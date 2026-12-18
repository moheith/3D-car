import { register } from 'node:module';
import { pathToFileURL } from 'node:url';

const threeUrl = pathToFileURL('./lib/three.module.min.js').href;
const hookCode = `export async function resolve(spec, ctx, next) {
  if (spec === 'three') return { url: ${JSON.stringify(threeUrl)}, shortCircuit: true };
  return next(spec, ctx);
}`;
register('data:text/javascript,' + encodeURIComponent(hookCode));

const modules = [
  '../lib/addons/postprocessing/EffectComposer.js',
  '../lib/addons/postprocessing/RenderPass.js',
  '../lib/addons/postprocessing/ShaderPass.js',
  '../lib/addons/postprocessing/MaskPass.js',
  '../lib/addons/postprocessing/UnrealBloomPass.js',
  '../lib/addons/postprocessing/SMAAPass.js',
  '../lib/addons/postprocessing/OutputPass.js',
  '../lib/addons/shaders/CopyShader.js',
  '../lib/addons/shaders/LuminosityHighPassShader.js',
  '../lib/addons/shaders/SMAAShader.js',
  '../lib/addons/shaders/VignetteShader.js',
  '../lib/addons/objects/Sky.js',
  '../lib/addons/objects/Lensflare.js',
  '../lib/addons/libs/meshopt_decoder.module.js',
  '../lib/addons/loaders/KTX2Loader.js',
  '../lib/addons/loaders/DRACOLoader.js',
  '../lib/addons/loaders/GLTFLoader.js',
];

for (const modPath of modules) {
  const mod = await import(modPath);
  console.log('OK:', modPath, '->', Object.keys(mod).join(', '));
}
console.log('ALL_MODULES_IMPORTED_SUCCESSFULLY');
