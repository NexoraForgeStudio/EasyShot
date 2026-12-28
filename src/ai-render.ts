import { loadImage, renderImageExport } from './render.ts';
import type { EditorDocument, ImageExportOptions } from './shared/model.ts';

async function render(document: EditorDocument, options: ImageExportOptions) {
  try {
    const image = await loadImage(document.source);
    if (image.naturalWidth !== document.width || image.naturalHeight !== document.height) throw new Error('原图尺寸与项目声明不一致');
    const background = document.frame?.background === 'image' ? await loadImage(document.frame.image!.source) : undefined;
    return await renderImageExport(image, document, options, background);
  } catch (error) {
    console.error(error);
    return { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) };
  }
}

Object.defineProperty(window, 'easyshotAiRender', { value: Object.freeze({ render }) });
