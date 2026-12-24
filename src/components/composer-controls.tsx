'use client';

import { Button } from '@/components/ui/button';
import { CardFooter } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { GPT_IMAGE_MODELS, type GptImageModel, type ImageBackground, type ImageOutputFormat } from '@/lib/models';
import { MAX_IMAGE_PROMPT_LENGTH } from '@/lib/upload-limits';
import {
    Box,
    Camera,
    ChevronDown,
    KeyRound,
    Lightbulb,
    Loader2,
    Lock,
    LockOpen,
    Mountain,
    Palette,
    Sparkles,
    Square,
    WandSparkles
} from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';

const INSPIRATIONS = [
    {
        label: '产品摄影',
        icon: Camera,
        generate: '一瓶琥珀色香水置于浅色石台上，柔和侧光，细腻玻璃质感，留白构图，高端品牌产品摄影。',
        edit: '保留参考图中的主体，将背景替换为浅色石台和柔和侧光，呈现高端品牌产品摄影的质感。'
    },
    {
        label: '自然风景',
        icon: Mountain,
        generate: '清晨薄雾中的山间湖泊，远山层叠，松林倒映在平静水面，柔和自然光，宁静的电影感风景摄影。',
        edit: '保留参考图中的主体，将场景改为清晨薄雾中的山间湖泊，融入自然光与宁静的电影感。'
    },
    {
        label: '插画海报',
        icon: Palette,
        generate: '一张以春日植物为主题的插画海报，抽象几何构图，奶油白与鼠尾草绿配色，纸张纹理，干净留白，无文字。',
        edit: '将参考图转换为现代插画海报，保留主体轮廓，使用奶油白与鼠尾草绿配色、纸张纹理和干净留白，无文字。'
    }
] as const;

export function PromptIdeas({
    mode,
    onPick,
    disabled,
    compact = false
}: {
    mode: 'generate' | 'edit';
    onPick: (idea: string) => void;
    disabled: boolean;
    compact?: boolean;
}) {
    return (
        <div className={compact ? 'studio-idea-shortcuts' : 'studio-idea-list'}>
            {INSPIRATIONS.map(({ label, icon: Icon, ...text }) => (
                <Button
                    key={label}
                    type='button'
                    variant={compact ? 'outline' : 'ghost'}
                    size='sm'
                    aria-label={compact ? `使用${label}灵感` : label}
                    title={text[mode]}
                    onClick={() => onPick(text[mode])}
                    disabled={disabled}>
                    <Icon />
                    {compact ? (
                        label
                    ) : (
                        <span>
                            {label}
                            <small>{text[mode]}</small>
                        </span>
                    )}
                </Button>
            ))}
        </div>
    );
}

export function ComposerPrompt({
    id,
    mode,
    value,
    onChange,
    disabled,
    draftStatus
}: {
    id: string;
    mode: 'generate' | 'edit';
    value: string;
    onChange: (value: string) => void;
    disabled: boolean;
    draftStatus: ReactNode;
}) {
    const [showInspirations, setShowInspirations] = useState(false);
    const field = useRef<HTMLTextAreaElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const append = !!value.trim();
    const remaining = MAX_IMAGE_PROMPT_LENGTH - value.length;
    const ideasTooLong = INSPIRATIONS.some((item) => item[mode].length + 1 > remaining);
    const choose = (idea: string) => {
        const text = append ? value + '\n' + idea : idea;
        onChange(text);
        setShowInspirations(false);
        requestAnimationFrame(() => {
            field.current?.focus();
            field.current?.setSelectionRange(text.length, text.length);
        });
    };
    return (
        <div
            className='studio-prompt-section'
            onKeyDown={(event) => {
                if (event.key === 'Escape' && showInspirations) {
                    event.preventDefault();
                    setShowInspirations(false);
                    trigger.current?.focus();
                }
            }}>
            <div className='studio-label-line'>
                <Label htmlFor={id}>{mode === 'generate' ? '画面描述' : '编辑描述'}</Label>
                <Button
                    ref={trigger}
                    type='button'
                    variant='link'
                    size='sm'
                    disabled={disabled}
                    aria-expanded={showInspirations}
                    aria-controls={`${id}-inspirations`}
                    onClick={() => setShowInspirations((show) => !show)}
                    className='studio-idea-toggle'>
                    <Lightbulb />
                    灵感
                    <ChevronDown className='size-3.5' />
                </Button>
            </div>
            {showInspirations && (
                <div className='studio-ideas studio-appear' id={`${id}-inspirations`}>
                    <p>
                        {ideasTooLong
                            ? '剩余字数不足，请缩短描述后再添加灵感。'
                            : append
                              ? '选择后追加到描述末尾'
                              : '选择一个示例填入描述'}
                    </p>
                    <PromptIdeas mode={mode} onPick={choose} disabled={disabled || ideasTooLong} />
                </div>
            )}
            <div className='studio-prompt-box'>
                <Textarea
                    ref={field}
                    id={id}
                    value={value}
                    onChange={(event) => onChange(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing)
                            return;
                        event.preventDefault();
                        if (!event.repeat)
                            event.currentTarget.form?.querySelector<HTMLButtonElement>('[data-submit]')?.click();
                    }}
                    placeholder={
                        mode === 'generate' ? '描述主体、场景、光线与风格…' : '描述要保留的内容和需要修改的部分…'
                    }
                    disabled={disabled}
                    maxLength={MAX_IMAGE_PROMPT_LENGTH}
                    required
                    className='studio-prompt'
                />
                {remaining < 500 && (
                    <span className='text-warning px-3 text-xs' role='status'>
                        还可输入 {remaining} 个字符
                    </span>
                )}
                {draftStatus}
            </div>
        </div>
    );
}

export function ComposerModel({
    id,
    value,
    onChange,
    disabled
}: {
    id: string;
    value: GptImageModel;
    onChange: (value: GptImageModel) => void;
    disabled: boolean;
}) {
    return (
        <div className='studio-field'>
            <Label htmlFor={id}>模型</Label>
            <Select value={value} onValueChange={(model) => onChange(model as GptImageModel)} disabled={disabled}>
                <SelectTrigger id={id} className='studio-model w-full'>
                    <Box aria-hidden />
                    <SelectValue placeholder='选择模型' />
                </SelectTrigger>
                <SelectContent>
                    <SelectGroup>
                        {GPT_IMAGE_MODELS.map((model) => (
                            <SelectItem
                                key={model}
                                value={model}
                                className='focus:bg-selected focus:text-primary text-[13px]'>
                                {model}
                            </SelectItem>
                        ))}
                    </SelectGroup>
                </SelectContent>
            </Select>
        </div>
    );
}

export function ComposerRequestOptions({
    idPrefix,
    n,
    enableStreaming,
    setEnableStreaming,
    partialImages,
    setPartialImages,
    disabled,
    passwordRequired,
    hasPassword,
    onOpenPassword
}: {
    idPrefix: string;
    n: number[];
    enableStreaming: boolean;
    setEnableStreaming: (value: boolean) => void;
    partialImages: 1 | 2 | 3;
    setPartialImages: (value: 1 | 2 | 3) => void;
    disabled: boolean;
    passwordRequired: boolean | null;
    hasPassword: boolean;
    onOpenPassword: () => void;
}) {
    return (
        <>
            <div className='studio-streaming'>
                <div className='flex items-center justify-between gap-3'>
                    <Label htmlFor={`${idPrefix}-streaming`} className='flex items-center gap-2.5 text-[13px]'>
                        <Checkbox
                            id={`${idPrefix}-streaming`}
                            checked={enableStreaming}
                            onCheckedChange={(checked) => setEnableStreaming(!!checked)}
                            disabled={disabled || n[0] > 1}
                            aria-describedby={`${idPrefix}-stream-help`}
                        />
                        实时预览
                    </Label>
                    <span id={`${idPrefix}-stream-help`} className='text-muted-foreground text-xs'>
                        {n[0] > 1 ? '仅支持单张生成' : '预览另计费'}
                    </span>
                </div>
                {enableStreaming && (
                    <div className='studio-appear bg-surface-subtle flex flex-col gap-2.5 rounded-md p-3'>
                        <div className='flex items-center justify-between gap-3'>
                            <span className='text-muted-foreground text-xs'>预览上限</span>
                            <ToggleGroup
                                type='single'
                                value={String(partialImages)}
                                disabled={disabled}
                                onValueChange={(value) => value && setPartialImages(Number(value) as 1 | 2 | 3)}
                                aria-label='预览上限'
                                aria-describedby={`${idPrefix}-preview-note`}
                                variant='outline'
                                className='studio-preview-count'
                                size='sm'>
                                {[1, 2, 3].map((count) => (
                                    <ToggleGroupItem key={count} value={String(count)} aria-label={`${count} 张预览`}>
                                        {count}
                                    </ToggleGroupItem>
                                ))}
                            </ToggleGroup>
                        </div>
                        <p id={`${idPrefix}-preview-note`} className='text-muted-foreground text-xs leading-5'>
                            生成较快时可能直接返回成图。每张预览额外消耗 100 个图像输出 token。
                        </p>
                    </div>
                )}
            </div>
            {passwordRequired && (
                <Button type='button' variant='outline' size='sm' onClick={onOpenPassword} className='justify-start'>
                    {hasPassword ? <Lock data-icon='inline-start' /> : <LockOpen data-icon='inline-start' />}
                    {hasPassword ? '更换访问密码' : '设置访问密码'}
                </Button>
            )}
        </>
    );
}

export type ComposerStatusProps = {
    draftStatus?: ReactNode;
    busyLabel?: string;
    onCancel?: () => void;
    isCancelling?: boolean;
    configurationStatus?: 'ready' | 'missing' | 'checking' | 'error';
    onOpenSettings?: () => void;
};

export function ComposerFooter({
    outputFormat,
    background,
    count,
    mode,
    isLoading,
    disabledReason,
    busyLabel,
    onCancel,
    isCancelling = false,
    configurationStatus = 'ready',
    onOpenSettings
}: {
    outputFormat: ImageOutputFormat;
    background: ImageBackground;
    count: number;
    mode: 'generate' | 'edit';
    isLoading: boolean;
    disabledReason?: string;
} & ComposerStatusProps) {
    const backgroundLabel = { auto: '自动背景', opaque: '不透明背景', transparent: '透明背景' }[background];
    const needsConfiguration = configurationStatus !== 'ready' && !isLoading;
    const checkingConfiguration = configurationStatus === 'checking';
    const disabled = isLoading || (needsConfiguration ? checkingConfiguration : !!disabledReason);
    const hint = needsConfiguration
        ? configurationStatus === 'error'
            ? '配置读取失败，请检查 API 设置'
            : checkingConfiguration
              ? '正在检查连接配置'
              : '保存密钥后仍需手动提交'
        : !isLoading && disabledReason
          ? disabledReason
          : `${outputFormat.toUpperCase()} · ${backgroundLabel} · ${count} 张`;
    const Icon =
        isLoading || checkingConfiguration
            ? Loader2
            : needsConfiguration
              ? KeyRound
              : mode === 'edit'
                ? WandSparkles
                : Sparkles;
    return (
        <CardFooter className='studio-submit'>
            <div className='studio-submit-hint'>
                <span id={`${mode}-hint`}>{hint}</span>
                {!disabled && !needsConfiguration && (
                    <kbd title='在描述框内按 Ctrl 或 ⌘ 加 Enter 提交'>Ctrl + Enter</kbd>
                )}
            </div>
            <div className='studio-submit-actions'>
                <Button
                    type={needsConfiguration ? 'button' : 'submit'}
                    data-submit
                    onClick={(event) => {
                        if (event.detail > 1) {
                            event.preventDefault();
                            return;
                        }
                        if (needsConfiguration) onOpenSettings?.();
                    }}
                    onKeyDown={(event) => {
                        if (event.repeat && event.key === 'Enter') event.preventDefault();
                    }}
                    aria-describedby={`${mode}-hint`}
                    aria-keyshortcuts='Control+Enter Meta+Enter'
                    aria-busy={isLoading || checkingConfiguration}
                    disabled={disabled}
                    size='lg'
                    className='studio-primary w-full min-w-0'>
                    <Icon className={isLoading || checkingConfiguration ? 'size-[18px] animate-spin' : 'size-[18px]'} />
                    {isLoading
                        ? busyLabel || '正在处理…'
                        : needsConfiguration
                          ? checkingConfiguration
                              ? '正在读取配置…'
                              : configurationStatus === 'error'
                                ? '检查 API 配置'
                                : '配置 API 后开始'
                          : mode === 'edit'
                            ? '生成编辑结果'
                            : '生成图片'}
                </Button>
                {isLoading && onCancel && (
                    <Button
                        type='button'
                        variant='danger'
                        size='sm'
                        disabled={isCancelling}
                        onClick={(event) => {
                            if (event.detail <= 1) onCancel();
                        }}>
                        <Square className='size-3 fill-current' />
                        停止
                    </Button>
                )}
            </div>
        </CardFooter>
    );
}
