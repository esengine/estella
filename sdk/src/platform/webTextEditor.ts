// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    platform/webTextEditor.ts
 * @brief   The web's {@link PlatformTextEditor}: a hidden textarea.
 *
 * The browser's own field brings keyboard layouts, IME, selection, clipboard and undo;
 * its value and selection are the truth while a field is focused.
 */
import type {
    PlatformCanvas, PlatformTextEditor, TextEditorEvent, TextEditorOptions, TextEditorState,
} from './types';
import { surfacePointerFrame } from './webSurface';

const PARKED_PX = '-9999px';

function createHiddenTextarea(doc: Document | undefined): HTMLTextAreaElement | null {
    if (!doc?.body) return null;
    const textarea = doc.createElement('textarea');
    textarea.style.position = 'fixed';
    // Parked off-screen until a field focuses, then moved to the caret so the IME
    // candidate window anchors there; invisible and click-through.
    textarea.style.left = PARKED_PX;
    textarea.style.top = PARKED_PX;
    textarea.style.width = '1px';
    textarea.style.height = '1px';
    textarea.style.opacity = '0';
    textarea.style.zIndex = '-1';
    textarea.style.pointerEvents = 'none';
    textarea.style.border = '0';
    textarea.style.padding = '0';
    textarea.tabIndex = -1;
    textarea.dataset.estellaTextEditor = 'true';
    textarea.autocomplete = 'off';
    textarea.setAttribute('autocorrect', 'off');
    textarea.setAttribute('autocapitalize', 'off');
    textarea.setAttribute('spellcheck', 'false');
    doc.body.appendChild(textarea);
    return textarea;
}

export function createWebTextEditor(surface?: PlatformCanvas): PlatformTextEditor | null {
    const canvas = surface && 'localName' in surface && surface.localName === 'canvas'
        ? surface as PlatformCanvas & HTMLCanvasElement : undefined;
    const textarea = createHiddenTextarea(canvas?.ownerDocument ?? globalThis.document);
    if (!textarea) return null;

    const handlers = new Set<(event: TextEditorEvent) => void>();
    const emit = (event: TextEditorEvent): void => {
        for (const handler of handlers) handler(event);
    };
    let composing = false;
    let multiline = false;

    const onInput = (): void => { if (!composing) emit({ kind: 'change' }); };
    const onCompositionStart = (): void => {
        composing = true;
        emit({ kind: 'composition', composing: true });
    };
    // The field reads the preedit live from the textarea, so an update carries no state.
    const onCompositionUpdate = (): void => emit({ kind: 'composition', composing: true });
    const onCompositionEnd = (): void => {
        composing = false;
        emit({ kind: 'composition', composing: false });
        emit({ kind: 'change' });
    };
    const onKeyDown = (e: KeyboardEvent): void => {
        if (composing || e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Escape') {
            emit({ kind: 'cancel' });
            return;
        }
        if (e.key === 'Enter' && !multiline) {
            e.preventDefault();
            emit({ kind: 'submit' });
            return;
        }
        // Caret motion and selection keys are the textarea's own; this only reports them.
        emit({ kind: 'change' });
    };
    const onBlur = (): void => {
        composing = false;
        emit({ kind: 'blur' });
    };

    textarea.addEventListener('input', onInput);
    textarea.addEventListener('compositionstart', onCompositionStart);
    textarea.addEventListener('compositionupdate', onCompositionUpdate);
    textarea.addEventListener('compositionend', onCompositionEnd);
    textarea.addEventListener('keydown', onKeyDown);
    textarea.addEventListener('blur', onBlur);

    const park = (): void => {
        if (textarea.style.left !== PARKED_PX) {
            textarea.style.left = PARKED_PX;
            textarea.style.top = PARKED_PX;
        }
    };

    return {
        focus(state: TextEditorState, options: TextEditorOptions): void {
            if (canvas && textarea.ownerDocument !== canvas.ownerDocument) canvas.ownerDocument.body.appendChild(textarea);
            composing = false;
            multiline = options.multiline;
            // No limit means removing the attribute: a negative maxLength throws IndexSizeError.
            if (options.maxLength > 0) textarea.maxLength = options.maxLength;
            else textarea.removeAttribute('maxlength');
            textarea.value = state.value;
            textarea.selectionStart = state.selectionStart;
            textarea.selectionEnd = state.selectionEnd;
            textarea.focus();
        },
        blur(): void {
            park();
            textarea.blur();
        },
        read(): TextEditorState {
            const value = textarea.value;
            return {
                value,
                selectionStart: textarea.selectionStart ?? value.length,
                selectionEnd: textarea.selectionEnd ?? value.length,
                backward: textarea.selectionDirection === 'backward',
            };
        },
        write(state: TextEditorState): void {
            if (textarea.value !== state.value) textarea.value = state.value;
            textarea.selectionStart = state.selectionStart;
            textarea.selectionEnd = state.selectionEnd;
        },
        setCaretAnchor(left: number, top: number): void {
            if (canvas && textarea.ownerDocument === canvas.ownerDocument) {
                const frame = surfacePointerFrame(canvas);
                left = frame.left + left / frame.scaleX;
                top = frame.top + top / frame.scaleY;
            }
            textarea.style.left = Math.round(left) + 'px';
            textarea.style.top = Math.round(top) + 'px';
        },
        subscribe(handler: (event: TextEditorEvent) => void): () => void {
            handlers.add(handler);
            return () => { handlers.delete(handler); };
        },
        dispose(): void {
            textarea.removeEventListener('input', onInput);
            textarea.removeEventListener('compositionstart', onCompositionStart);
            textarea.removeEventListener('compositionupdate', onCompositionUpdate);
            textarea.removeEventListener('compositionend', onCompositionEnd);
            textarea.removeEventListener('keydown', onKeyDown);
            textarea.removeEventListener('blur', onBlur);
            textarea.remove();
            handlers.clear();
        },
    };
}
