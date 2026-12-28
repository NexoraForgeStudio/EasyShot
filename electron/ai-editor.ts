import type { Annotation, EditorDocument } from '../src/shared/model.ts';
import { parseDocumentFlip } from '../src/shared/editor.ts';
import { parseFrameStyle } from '../src/shared/frame.ts';
import { parseMockupStyle } from '../src/shared/mockup.ts';
import { parseSpotlightOpacity } from '../src/shared/annotations.ts';
import { parseProject, projectVersion } from '../src/shared/project.ts';

export type EditorOperation =
  | { type: 'annotation.add'; annotation: Annotation }
  | { type: 'annotation.update'; id: string; patch: Partial<Annotation> }
  | { type: 'annotation.remove'; id: string }
  | { type: 'annotation.clear' }
  | { type: 'crop.set'; rect: EditorDocument['crop'] }
  | { type: 'frame.set'; frame: EditorDocument['frame'] }
  | { type: 'flip.set'; flip: EditorDocument['flip'] }
  | { type: 'mockup.set'; mockup: EditorDocument['mockup'] }
  | { type: 'spotlight.set'; opacity: number };

function validate(document: EditorDocument): EditorDocument {
  return parseProject({ format: 'easyshot', version: projectVersion(document), name: 'AI edit', document }).document;
}

export function applyEditorOperations(document: EditorDocument, operations: EditorOperation[]): EditorDocument {
  if (!Array.isArray(operations) || operations.length > 2000) throw new Error('编辑操作格式或数量无效');
  let next = structuredClone(document);
  for (const operation of operations) {
    if (!operation || typeof operation !== 'object') throw new Error('编辑操作格式无效');
    switch (operation.type) {
      case 'annotation.add': {
        if (next.annotations.some(item => item.id === operation.annotation?.id)) throw new Error('标注 ID 重复');
        next.annotations.push(structuredClone(operation.annotation));
        break;
      }
      case 'annotation.update': {
        const index = next.annotations.findIndex(item => item.id === operation.id);
        if (index < 0) throw new Error('要更新的标注不存在');
        if ('id' in operation.patch) throw new Error('标注 ID 不可修改');
        next.annotations[index] = { ...next.annotations[index], ...structuredClone(operation.patch) };
        break;
      }
      case 'annotation.remove': {
        const index = next.annotations.findIndex(item => item.id === operation.id);
        if (index >= 0) next.annotations.splice(index, 1);
        break;
      }
      case 'annotation.clear': next.annotations = []; break;
      case 'crop.set': next.crop = structuredClone(operation.rect); break;
      case 'frame.set': next.frame = parseFrameStyle(operation.frame); break;
      case 'flip.set': next.flip = parseDocumentFlip(operation.flip); break;
      case 'mockup.set': next.mockup = parseMockupStyle(operation.mockup); break;
      case 'spotlight.set': next.spotlightOpacity = parseSpotlightOpacity(operation.opacity); break;
      default: throw new Error(`未知编辑操作：${(operation as { type: unknown }).type}`);
    }
  }
  return validate(next);
}
