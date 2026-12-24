'use client';

import { ConnectionGuide } from '@/components/connection-guide';
import { EditingForm, type EditingFormData } from '@/components/editing-form';
import { GenerationForm, type GenerationFormData } from '@/components/generation-form';
import { HistoryPanel } from '@/components/history-panel';
import { HistoryThumbnail } from '@/components/history-thumbnail';
import { ImageOutput } from '@/components/image-output';
import { LibraryStorageDialog } from '@/components/library-storage-dialog';
import { ModeToggle } from '@/components/mode-toggle';
import { PasswordDialog } from '@/components/password-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle
} from '@/components/ui/dialog';
import { useComposerDraft } from '@/hooks/use-composer-draft';
import { useEditingComposer } from '@/hooks/use-editing-composer';
import { useGenerationComposer } from '@/hooks/use-generation-composer';
import { useImageHistory } from '@/hooks/use-image-history';
import { useImageTask } from '@/hooks/use-image-task';
import { useKeyboardViewport } from '@/hooks/use-keyboard-viewport';
import { useWorkbenchConfig } from '@/hooks/use-workbench-config';
import { DEFAULT_COMPOSER_VALUES, historyComposerValues } from '@/lib/composer-draft';
import { historyImageStorage, type DisplayImage, type HistoryMetadata } from '@/lib/history-types';
import { createImageRequest } from '@/lib/image-request';
import { readImageBlob } from '@/lib/image-response';
import { isGptImageModel } from '@/lib/models';
import { MAX_IMAGE_PAYLOAD_BYTES } from '@/lib/upload-limits';
import {
    CheckCheck,
    ChevronDown,
    CloudOff,
    Eraser,
    History,
    ImageIcon,
    Loader2,
    SlidersHorizontal,
    X
} from 'lucide-react';
import * as React from 'react';

type Surface = 'compose' | 'canvas' | 'history';
const SURFACES = [
    ['compose', '创作', SlidersHorizontal],
    ['canvas', '画布', ImageIcon],
    ['history', '记录', History]
] as const;
const MOBILE_QUERY = '(max-width: 767px)';
function subscribeMobileView(onChange: () => void) {
    const media = window.matchMedia(MOBILE_QUERY);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
}
const getMobileView = () => window.matchMedia(MOBILE_QUERY).matches;
const getServerMobileView = () => false;

function focusPrompt(mode: 'generate' | 'edit') {
    requestAnimationFrame(() => {
        if (document.querySelector('[role="dialog"][data-state="open"]')) return;
        document.getElementById(mode === 'edit' ? 'edit-prompt' : 'prompt')?.focus();
    });
}

export default function HomePage() {
    useKeyboardViewport();
    const isMobile = React.useSyncExternalStore(subscribeMobileView, getMobileView, getServerMobileView);
    const [mode, setMode] = React.useState<'generate' | 'edit'>('generate');
    const [surface, setSurface] = React.useState<Surface>('compose');
    const [isSendingToEdit, setIsSendingToEdit] = React.useState(false);
    const [replaceSource, setReplaceSource] = React.useState<DisplayImage | null>(null);
    const [maskHost, setMaskHost] = React.useState<HTMLDivElement | null>(null);
    const [historyExpanded, setHistoryExpanded] = React.useState(true);
    const [itemToDelete, setItemToDelete] = React.useState<HistoryMetadata | null>(null);
    const [skipDialog, setSkipDialog] = React.useState(false);
    const [clearOpen, setClearOpen] = React.useState(false);
    const [clearError, setClearError] = React.useState<string | null>(null);
    const [settingsOpen, setSettingsOpen] = React.useState(false);
    const [clearDraftOpen, setClearDraftOpen] = React.useState(false);
    const [storageOpen, setStorageOpen] = React.useState(false);
    const [reuseEntry, setReuseEntry] = React.useState<HistoryMetadata | null>(null);
    const [notice, setNotice] = React.useState<string | null>(null);
    const [compareUrl, setCompareUrl] = React.useState<string | null>(null);
    const sending = React.useRef<{ version: number; controller: AbortController | null }>({
        version: 0,
        controller: null
    });
    const config = useWorkbenchConfig();
    const library = useImageHistory(surface === 'history', config.invalidPassword);
    const task = useImageTask({
        onStart: () => {
            setNotice(null);
            library.beginTask();
        },
        onResult: library.recordResult,
        onError: library.setError,
        onInvalidPassword: config.invalidPassword,
        onNotice: setNotice
    });
    const generation = useGenerationComposer();
    const editing = useEditingComposer();
    const generationDraft = useComposerDraft('generate', generation.draft, generation.restoreDraft);
    const editingDraft = useComposerDraft('edit', editing.draft, editing.restoreDraft);
    const activeDraft = mode === 'generate' ? generationDraft : editingDraft;
    const { setPrompt } = generation;
    const { loadImage } = editing;
    const { setError } = library;
    const pickIdea = React.useCallback(
        (idea: string) => {
            setPrompt(idea);
            setSurface('compose');
            focusPrompt('generate');
        },
        [setPrompt]
    );
    const chooseFiles = React.useCallback(() => {
        setSurface('compose');
        document.getElementById('image-files-input')?.click();
    }, []);
    React.useEffect(
        () => () => {
            if (compareUrl) URL.revokeObjectURL(compareUrl);
        },
        [compareUrl]
    );
    const maskVisible = mode === 'edit' && editing.showMaskEditor && !task.isLoading;
    const previousMask = React.useRef(false);
    React.useEffect(() => {
        if (maskVisible && !previousMask.current) queueMicrotask(() => setSurface('canvas'));
        previousMask.current = maskVisible;
    }, [maskVisible]);
    React.useEffect(() => {
        const current = sending.current;
        return () => {
            current.version++;
            current.controller?.abort();
        };
    }, []);

    const cancelSending = () => {
        sending.current.version++;
        sending.current.controller?.abort();
        sending.current.controller = null;
        setIsSendingToEdit(false);
    };
    const changeMode = (next: 'generate' | 'edit') => {
        cancelSending();
        setMode(next);
    };
    const openSettings = () => {
        setSettingsOpen(true);
        void config.refresh();
    };
    const selectHistory = async (entry: HistoryMetadata) => {
        cancelSending();
        setCompareUrl(null);
        editing.formProps.setEditShowMaskEditor(false);
        setSurface('canvas');
        await library.selectHistory(entry);
        if (surface === 'history') {
            requestAnimationFrame(() => {
                if (document.activeElement === document.body)
                    document.querySelector<HTMLElement>('.studio-output')?.focus({ preventScroll: true });
            });
        }
    };
    const submit = async (data: GenerationFormData | EditingFormData) => {
        if (task.isLoading || isSendingToEdit || !activeDraft.ready) return;
        if (config.config.configured !== true || config.configError) {
            openSettings();
            return;
        }
        if (config.passwordRequired && !config.passwordHash) {
            config.setPasswordOpen(true);
            return;
        }
        const options = mode === 'generate' ? generation : editing.formProps;
        const request = createImageRequest(data, mode, options.enableStreaming, options.partialImages);
        setCompareUrl(
            request.mode === 'edit' && request.imageFiles[0] ? URL.createObjectURL(request.imageFiles[0]) : null
        );
        editing.formProps.setEditShowMaskEditor(false);
        setSurface('canvas');
        await task.run(request, config.passwordHash);
    };
    const sendToEdit = React.useCallback(
        async (image: DisplayImage) => {
            if (task.isLoading || sending.current.controller) return;
            if (!editingDraft.ready) {
                setNotice('请先完成编辑草稿恢复，或选择暂不恢复，再继续编辑。');
                return;
            }
            const controller = new AbortController();
            const version = ++sending.current.version;
            sending.current.controller = controller;
            setIsSendingToEdit(true);
            setNotice(null);
            setError(null);
            try {
                const response = await fetch(image.path, { signal: controller.signal });
                const blob = await readImageBlob(response, MAX_IMAGE_PAYLOAD_BYTES, {
                    unavailable: '原图不可用，无法继续编辑。',
                    tooLarge: `原图超过编辑上限 ${MAX_IMAGE_PAYLOAD_BYTES / 1024 / 1024} MiB，请先下载并压缩后再上传。`
                });
                if (version !== sending.current.version) return;
                loadImage(new File([blob], image.filename, { type: blob.type || 'image/png' }));
                setMode('edit');
                setSurface('compose');
                focusPrompt('edit');
            } catch (cause) {
                if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '无法读取原图。');
            } finally {
                if (version === sending.current.version) {
                    sending.current.controller = null;
                    setIsSendingToEdit(false);
                }
            }
        },
        [task.isLoading, editingDraft.ready, loadImage, setError]
    );
    const protectSources =
        editing.imageFiles.length > 1 ||
        !!editing.formProps.editBaseMaskFile ||
        !!editing.formProps.editGeneratedMaskFile ||
        !!editing.formProps.editDrawnPoints.length;
    const requestDelete = (entry: HistoryMetadata) => {
        if (library.deleting || library.retrying) return;
        if (
            config.passwordRequired &&
            !config.passwordHash &&
            entry.images.some((image) => historyImageStorage(image, entry) === 'fs')
        ) {
            config.setPasswordOpen(true);
            return;
        }
        if (config.skipDelete) void library.deleteItem(entry, config.passwordHash);
        else {
            setSkipDialog(config.skipDelete);
            setItemToDelete(entry);
        }
    };
    const confirmDelete = async () => {
        if (!itemToDelete || library.deleting || library.retrying) return;
        if (await library.deleteItem(itemToDelete, config.passwordHash)) config.setSkipDelete(skipDialog);
        setItemToDelete(null);
    };
    const draftStatus = (
        <div className='studio-draft-status'>
            <span role='status' title='草稿保存在当前浏览器'>
                {activeDraft.status === 'failed' ? (
                    <CloudOff />
                ) : activeDraft.status === 'loading' || activeDraft.status === 'saving' ? (
                    <Loader2 className='animate-spin' />
                ) : (
                    <CheckCheck />
                )}
                {activeDraft.status === 'loading'
                    ? '正在恢复草稿'
                    : activeDraft.status === 'failed'
                      ? '草稿未保存'
                      : activeDraft.status === 'saving'
                        ? '正在保存草稿'
                        : '草稿已保存'}
            </span>
            <Button
                type='button'
                variant='danger'
                size='sm'
                disabled={task.isLoading || isSendingToEdit || !activeDraft.ready}
                onClick={() => setClearDraftOpen(true)}>
                <Eraser />
                清空草稿
            </Button>
        </div>
    );
    const commonForm = {
        onSubmit: submit,
        isLoading: task.isLoading || isSendingToEdit || !activeDraft.ready,
        currentMode: mode,
        isPasswordRequiredByBackend: config.passwordRequired,
        clientPasswordHash: config.passwordHash,
        onOpenPasswordDialog: () => config.setPasswordOpen(true),
        busyLabel: task.isLoading
            ? task.isCancelling
                ? '正在停止…'
                : task.taskMode === 'edit'
                  ? '正在编辑…'
                  : '正在生成…'
            : isSendingToEdit
              ? '正在读取原图…'
              : '正在恢复草稿…',
        isCancelling: task.isCancelling,
        onCancel: task.isLoading
            ? task.cancel
            : isSendingToEdit
              ? () => {
                    cancelSending();
                    setNotice('已停止读取原图。');
                }
              : undefined,
        configurationStatus: config.configError
            ? ('error' as const)
            : config.config.configured === null
              ? ('checking' as const)
              : config.config.configured
                ? ('ready' as const)
                : ('missing' as const),
        onOpenSettings: openSettings
    };
    const applyReuse = (entry: HistoryMetadata) => {
        cancelSending();
        const values = historyComposerValues(entry);
        if (entry.mode === 'generate') generation.restoreDraft({ values });
        else editing.restoreDraft({ values, references: [], baseMask: null, mask: null, points: [] });
        setMode(entry.mode);
        setSurface('compose');
        setReuseEntry(null);
        focusPrompt(entry.mode);
        setNotice(
            `${entry.mode === 'edit' ? '参数已填回，请重新添加原参考图和蒙版。' : '参数已填回，调整后可手动生成。'}${entry.model && !isGptImageModel(entry.model) ? '原模型已不可选，已使用默认模型。' : ''}`
        );
    };
    const needsPersistence = library.temporaryCount > 0 || library.pendingCount > 0;
    const notices =
        notice ||
        generationDraft.message ||
        editingDraft.message ||
        library.error ||
        needsPersistence ||
        library.storageWarning ||
        library.databaseFailed ||
        library.migrationError ||
        library.migration?.status === 'partial' ||
        library.migration?.status === 'needs-recovery';

    return (
        <main
            className='studio-app'
            onDragOver={(event) => {
                if (event.dataTransfer.types.includes('Files') && !event.defaultPrevented) {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = 'none';
                }
            }}
            onDrop={(event) => {
                if (event.dataTransfer.types.includes('Files')) event.preventDefault();
            }}>
            <ConnectionGuide
                historyOpen={surface === 'history'}
                onToggleHistory={() => setSurface(surface === 'history' ? 'canvas' : 'history')}
                open={settingsOpen}
                onOpenChange={setSettingsOpen}
                configured={config.config.configured}
                source={config.config.source}
                checkFailed={!!config.configError}
                configError={config.configError}
                onRefresh={config.refresh}
                onConfigChange={config.applyConfig}
                isTaskRunning={task.isLoading}
                passwordRequired={!!config.passwordRequired}
                clientPasswordHash={config.passwordHash}
                onPasswordAccepted={config.acceptPasswordHash}
            />
            <nav className='studio-mobile-nav' role='tablist' aria-label='工作台视图'>
                {SURFACES.map(([value, label, Icon], index) => (
                    <button
                        key={value}
                        id={`studio-tab-${value}`}
                        type='button'
                        role='tab'
                        aria-controls={`studio-panel-${value}`}
                        aria-selected={surface === value}
                        tabIndex={surface === value ? 0 : -1}
                        onClick={() => setSurface(value)}
                        onKeyDown={(event) => {
                            const nextIndex =
                                event.key === 'ArrowRight'
                                    ? (index + 1) % SURFACES.length
                                    : event.key === 'ArrowLeft'
                                      ? (index + SURFACES.length - 1) % SURFACES.length
                                      : event.key === 'Home'
                                        ? 0
                                        : event.key === 'End'
                                          ? SURFACES.length - 1
                                          : null;
                            if (nextIndex === null) return;
                            event.preventDefault();
                            const next = SURFACES[nextIndex][0];
                            setSurface(next);
                            document.getElementById(`studio-tab-${next}`)?.focus();
                        }}>
                        <Icon size={16} aria-hidden />
                        {label}
                        {value === 'canvas' && task.isLoading && <span className='studio-busy-dot' />}
                    </button>
                ))}
            </nav>
            {notices && (
                <div className='studio-notices' aria-label='工作台通知'>
                    {notice && (
                        <div className='studio-notice' role='status'>
                            <p>{notice}</p>
                            <Button
                                type='button'
                                variant='outline'
                                size='icon'
                                aria-label='关闭操作提示'
                                onClick={() => setNotice(null)}>
                                <X />
                            </Button>
                        </div>
                    )}
                    {[generationDraft, editingDraft].map(
                        (draft, index) =>
                            draft.message && (
                                <div key={index} className='studio-notice' role='status'>
                                    <p>
                                        {index === 0 ? '文生图' : '编辑'}：{draft.message}
                                    </p>
                                    <Button variant='outline' size='sm' onClick={() => void draft.retry()}>
                                        重试草稿
                                    </Button>
                                    {!draft.ready && (
                                        <Button variant='ghost' size='sm' onClick={draft.continueWithoutRestore}>
                                            暂不恢复
                                        </Button>
                                    )}
                                </div>
                            )
                    )}
                    {library.error && (
                        <div className='studio-notice studio-notice-error' role='alert'>
                            <p>{library.error}</p>
                            <Button
                                type='button'
                                variant='outline'
                                size='icon'
                                aria-label='关闭错误提示'
                                onClick={() => library.setError(null)}>
                                <X />
                            </Button>
                        </div>
                    )}
                    {needsPersistence && (
                        <div className='studio-notice' role='status'>
                            <div>
                                {library.temporaryCount > 0 && (
                                    <p>
                                        {library.temporaryCount}{' '}
                                        张图片尚未保存，原图仍可预览和下载。请下载后再关闭页面。
                                    </p>
                                )}
                                {library.temporaryImages.map(({ url, filename }, index) =>
                                    library.result?.some((image) => image.path === url) ? null : (
                                        <a
                                            key={url}
                                            href={url}
                                            download={filename}
                                            className='mr-3 inline-block underline'>
                                            下载未保存原图 {index + 1}
                                        </a>
                                    )
                                )}
                                {library.pendingCount > 0 && (
                                    <p>{library.pendingCount} 条历史更改尚未保存，请重试后再关闭页面。</p>
                                )}
                            </div>
                            <Button
                                variant='outline'
                                size='sm'
                                disabled={library.retrying || library.deleting}
                                onClick={() => void library.retryPersistence()}>
                                {library.retrying ? <Loader2 className='animate-spin' /> : null}重试保存
                            </Button>
                        </div>
                    )}
                    {library.storageWarning && (
                        <div className='studio-notice' role='status'>
                            <p>{library.storageWarning}</p>
                        </div>
                    )}
                    {library.databaseFailed && (
                        <div className='studio-notice' role='alert'>
                            <p>无法读取浏览器历史数据库。请先下载原图，恢复存储后再刷新。</p>
                        </div>
                    )}
                    {(library.migrationError ||
                        library.migration?.status === 'partial' ||
                        library.migration?.status === 'needs-recovery') && (
                        <div className='studio-notice' role='status'>
                            <p>
                                {library.migration?.status === 'needs-recovery'
                                    ? '发现旧版迁移后保留的历史。原始数据未删除，可手动恢复。'
                                    : '部分旧历史尚未迁移，原始数据已保留。请修复格式后重试。'}
                            </p>
                            <Button size='sm' variant='outline' onClick={() => void library.recoverLegacy()}>
                                恢复遗留记录
                            </Button>
                        </div>
                    )}
                </div>
            )}
            <div className='studio-workspace' data-view={surface}>
                <aside
                    id='studio-panel-compose'
                    role={isMobile ? 'tabpanel' : undefined}
                    aria-labelledby={isMobile ? 'studio-tab-compose' : undefined}
                    tabIndex={isMobile ? 0 : undefined}
                    className='studio-composer'
                    aria-label='创作参数'>
                    <ModeToggle currentMode={mode} onModeChange={changeMode} />
                    <div
                        id='generate-form'
                        role='tabpanel'
                        aria-labelledby='mode-generate'
                        className={mode === 'generate' ? 'studio-form-slot' : 'hidden'}>
                        <GenerationForm
                            {...generation}
                            {...commonForm}
                            draftStatus={mode === 'generate' ? draftStatus : null}
                        />
                    </div>
                    <div
                        id='edit-form'
                        role='tabpanel'
                        aria-labelledby='mode-edit'
                        className={mode === 'edit' ? 'studio-form-slot' : 'hidden'}>
                        <EditingForm
                            {...editing.formProps}
                            {...commonForm}
                            draftReady={editingDraft.ready}
                            acceptPaste={surface !== 'history'}
                            draftStatus={mode === 'edit' ? draftStatus : null}
                            maskEditorHost={maskHost}
                        />
                    </div>
                </aside>
                <section
                    id='studio-panel-canvas'
                    role={isMobile ? 'tabpanel' : undefined}
                    aria-labelledby={isMobile ? 'studio-tab-canvas' : undefined}
                    tabIndex={isMobile ? 0 : undefined}
                    className='studio-stage'
                    aria-label='图片工作区'>
                    <div ref={setMaskHost} className={maskVisible ? 'studio-mask-host' : 'hidden'} />
                    <div className={maskVisible ? 'hidden' : 'studio-output-slot'}>
                        <ImageOutput
                            imageBatch={library.result}
                            viewMode={library.viewMode}
                            onViewChange={library.setViewMode}
                            isLoading={task.isLoading || isSendingToEdit}
                            loadingStartTime={task.startedAt}
                            taskMode={task.taskMode}
                            isCancelling={task.isCancelling}
                            onCancel={commonForm.onCancel}
                            onSendToEdit={protectSources ? setReplaceSource : sendToEdit}
                            currentMode={mode}
                            baseImagePreviewUrl={editing.sourceImagePreviewUrls[0] ?? null}
                            streamingPreviewImages={task.previews}
                            onPickIdea={!generation.prompt.trim() && generationDraft.ready ? pickIdea : undefined}
                            onChooseFiles={editingDraft.ready ? chooseFiles : undefined}
                            configured={config.config.configured}
                            compareImageUrl={compareUrl ?? undefined}
                        />
                    </div>
                    {library.recentHistory.length > 0 && !maskVisible && (
                        <div className='studio-recent' data-expanded={historyExpanded}>
                            <Button
                                type='button'
                                variant='ghost'
                                size='sm'
                                onClick={() => setHistoryExpanded((value) => !value)}
                                aria-controls='recent-thumbnails'
                                aria-expanded={historyExpanded}>
                                最近创作
                                <ChevronDown className={historyExpanded ? '' : '-rotate-90'} />
                            </Button>
                            <div id='recent-thumbnails' className='studio-recent-thumbnails'>
                                {library.recentHistory.map((entry) => {
                                    const image = entry.images[0];
                                    return (
                                        <button
                                            key={entry.id}
                                            type='button'
                                            data-slot='image-button'
                                            aria-label={`回看 ${entry.prompt || '未命名作品'}`}
                                            title={entry.prompt || '未命名作品'}
                                            aria-current={library.resultId === entry.id || undefined}
                                            data-selected={library.resultId === entry.id || undefined}
                                            onClick={() => void selectHistory(entry)}>
                                            <HistoryThumbnail
                                                filename={image.filename}
                                                mode={historyImageStorage(image, entry)}
                                                temporaryUrl={library.getTemporaryUrl(image.filename, entry.id)}
                                                alt={entry.prompt || '创作缩略图'}
                                            />
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </section>
                <section
                    id='studio-panel-history'
                    role={isMobile ? 'tabpanel' : undefined}
                    aria-labelledby={isMobile ? 'studio-tab-history' : undefined}
                    tabIndex={isMobile ? 0 : undefined}
                    className='studio-history-surface'
                    aria-label='创作记录区域'>
                    {surface === 'history' && (
                        <HistoryPanel
                            skipDelete={config.skipDelete}
                            onRestoreConfirmation={() => config.setSkipDelete(false)}
                            history={library.history}
                            loading={library.loadingHistory}
                            loadingSummary={library.loadingSummary}
                            summary={library.summary}
                            filteredCount={library.filteredCount}
                            page={library.page}
                            onPageChange={library.setPage}
                            query={library.query}
                            onQueryChange={library.setQuery}
                            favoritesOnly={library.favoritesOnly}
                            onFavoritesChange={library.setFavoritesOnly}
                            onToggleFavorite={library.toggleFavorite}
                            onReuse={(entry) => setReuseEntry(entry)}
                            onManageStorage={() => setStorageOpen(true)}
                            onSelectImage={(entry) => void selectHistory(entry)}
                            onClearHistory={() => {
                                setClearError(null);
                                setClearOpen(true);
                            }}
                            getImageSrc={library.getTemporaryUrl}
                            onDeleteItemRequest={requestDelete}
                            itemPendingDeleteConfirmation={itemToDelete}
                            onConfirmDeletion={() => void confirmDelete()}
                            onCancelDeletion={() => setItemToDelete(null)}
                            deletePreferenceDialogValue={skipDialog}
                            onDeletePreferenceDialogChange={setSkipDialog}
                            busy={library.deleting || library.retrying}
                        />
                    )}
                </section>
            </div>
            <Dialog
                open={!!replaceSource}
                onOpenChange={(open) => {
                    if (!open) setReplaceSource(null);
                }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>用这张原图继续编辑？</DialogTitle>
                        <DialogDescription>
                            这会替换编辑草稿中的 {editing.imageFiles.length}{' '}
                            张参考图，并清除原有蒙版。编辑描述和参数保留，不会自动提交。
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button variant='outline' onClick={() => setReplaceSource(null)}>
                            取消
                        </Button>
                        <Button
                            onClick={() => {
                                if (replaceSource) void sendToEdit(replaceSource);
                                setReplaceSource(null);
                            }}>
                            替换参考图
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <PasswordDialog
                isOpen={config.passwordOpen}
                onOpenChange={config.setPasswordOpen}
                onSave={(password) =>
                    void config.savePassword(password).catch(() => library.setError('无法处理密码，请刷新页面后重试。'))
                }
                title={config.passwordError ? '访问密码不正确' : '工作台访问密码'}
                description='输入工作台操作密码。保存后请手动重新提交，工作台不会自动重试付费请求。'
            />
            <LibraryStorageDialog
                open={storageOpen}
                onOpenChange={setStorageOpen}
                getTemporaryUrl={library.getTemporaryUrl}
                hasPendingChanges={library.pendingCount > 0}
                onImported={() => setNotice('备份已导入，图片和参数已保存在当前浏览器。')}
            />
            <Dialog open={clearDraftOpen} onOpenChange={setClearDraftOpen}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>清空当前草稿？</DialogTitle>
                        <DialogDescription>当前模式的描述、参数、参考图和蒙版会重置，创作记录保留。</DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button variant='outline' onClick={() => setClearDraftOpen(false)}>
                            取消
                        </Button>
                        <Button
                            variant='destructive'
                            onClick={() => {
                                if (mode === 'generate') generation.restoreDraft({ values: DEFAULT_COMPOSER_VALUES });
                                else
                                    editing.restoreDraft({
                                        values: DEFAULT_COMPOSER_VALUES,
                                        references: [],
                                        points: []
                                    });
                                setClearDraftOpen(false);
                            }}>
                            确认清空草稿
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <Dialog
                open={!!reuseEntry}
                onOpenChange={(open) => {
                    if (!open) setReuseEntry(null);
                }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>复用这次创作参数？</DialogTitle>
                        <DialogDescription>
                            将替换{reuseEntry?.mode === 'edit' ? '编辑' : '文生图'}草稿的提示词和参数。
                            {reuseEntry?.mode === 'edit' ? '原始参考图和蒙版未保存在历史中，需要重新添加。' : ''}
                            不会自动生成图片。
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button variant='outline' onClick={() => setReuseEntry(null)}>
                            取消
                        </Button>
                        <Button
                            disabled={
                                task.isLoading ||
                                isSendingToEdit ||
                                !(reuseEntry?.mode === 'edit' ? editingDraft.ready : generationDraft.ready)
                            }
                            onClick={() => {
                                if (reuseEntry) applyReuse(reuseEntry);
                            }}>
                            确认复用
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <Dialog
                open={clearOpen}
                onOpenChange={(open) => {
                    if (library.deleting) return;
                    setClearOpen(open);
                    if (!open) setClearError(null);
                }}>
                <DialogContent closeDisabled={library.deleting}>
                    <DialogHeader>
                        <DialogTitle>清空创作记录？</DialogTitle>
                        <DialogDescription>
                            将清空全部 {library.summary.count} 条记录（含收藏，共 {library.summary.images}{' '}
                            张图片），不限于当前页或筛选结果。浏览器保存的原图会一并删除，工作台磁盘原图保留。此操作无法撤销。
                        </DialogDescription>
                    </DialogHeader>
                    {clearError && (
                        <Alert variant='destructive'>
                            <AlertDescription>{clearError}</AlertDescription>
                        </Alert>
                    )}
                    <DialogFooter>
                        <Button variant='outline' disabled={library.deleting} onClick={() => setClearOpen(false)}>
                            取消
                        </Button>
                        <Button
                            variant='destructive'
                            disabled={library.deleting}
                            onClick={() => {
                                setClearError(null);
                                void library.clearHistory().then((success) => {
                                    if (success) setClearOpen(false);
                                    else setClearError('清空历史失败，原图和记录已保留。请重试。');
                                });
                            }}>
                            {library.deleting && <Loader2 className='animate-spin' />}确认清空
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </main>
    );
}
