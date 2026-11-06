'use client';

import { Button } from '@/components/ui/button';
import { CardFooter } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { GPT_IMAGE_MODELS, type GptImageModel, type ImageBackground, type ImageOutputFormat } from '@/lib/models';
import { Lightbulb, Loader2, Lock, LockOpen, Sparkles } from 'lucide-react';

const INSPIRATIONS = [
    {
        label: '产品摄影',
        generate: '一瓶琥珀色香水置于浅色石台上，柔和侧光，细腻玻璃质感，留白构图，高端品牌产品摄影。',
        edit: '保留参考图中的主体，将背景替换为浅色石台和柔和侧光，呈现高端品牌产品摄影的质感。'
    },
    {
        label: '自然风景',
        generate: '清晨薄雾中的山间湖泊，远山层叠，松林倒映在平静水面，柔和自然光，宁静的电影感风景摄影。',
        edit: '保留参考图中的主体，将场景改为清晨薄雾中的山间湖泊，融入自然光与宁静的电影感。'
    },
    {
        label: '插画海报',
        generate: '一张以春日植物为主题的插画海报，抽象几何构图，奶油白与鼠尾草绿配色，纸张纹理，干净留白，无文字。',
        edit: '将参考图转换为现代插画海报，保留主体轮廓，使用奶油白与鼠尾草绿配色、纸张纹理和干净留白，无文字。'
    }
] as const;

export function ComposerPrompt({
    id, mode, value, onChange, disabled
}: {
    id: string;
    mode: 'generate' | 'edit';
    value: string;
    onChange: (value: string) => void;
    disabled: boolean;
}) {
    return (
        <div className='flex flex-col gap-2.5'>
            <Label htmlFor={id} className='text-[13px] font-medium text-foreground'>
                {mode === 'generate' ? '画面描述' : '编辑描述'}
            </Label>
            <Textarea
                id={id}
                value={value}
                onChange={(event) => onChange(event.target.value)}
                placeholder={mode === 'generate' ? '描述主体、场景、光线与风格…' : '描述你希望保留的内容，以及需要修改的部分…'}
                disabled={disabled}
                required
                className='studio-input min-h-[130px] resize-y rounded-lg px-3.5 py-3 text-sm leading-6 placeholder:text-muted-foreground/80'
            />
            <div className='flex flex-wrap items-center gap-1.5'>
                <span className='mr-1 inline-flex items-center gap-1 text-[11px] text-muted-foreground'>
                    <Lightbulb className='size-3.5' /> 试试灵感
                </span>
                {INSPIRATIONS.map((item) => (
                    <Button key={item.label} type='button' variant='outline' size='sm' disabled={disabled}
                        onClick={() => onChange(item[mode])}
                        className='h-6.5 rounded-md border-input bg-secondary px-2 text-[11px] font-normal text-secondary-foreground hover:border-selected-border hover:bg-accent hover:text-primary'>
                        {item.label}
                    </Button>
                ))}
            </div>
        </div>
    );
}

export function ComposerModel({ id, value, onChange, disabled }: {
    id: string; value: GptImageModel; onChange: (value: GptImageModel) => void; disabled: boolean;
}) {
    return (
        <div className='flex flex-col gap-2'>
            <Label htmlFor={id} className='text-[13px] font-medium text-foreground'>模型</Label>
            <Select value={value} onValueChange={(model) => onChange(model as GptImageModel)} disabled={disabled}>
                <SelectTrigger id={id} className='studio-input h-10 w-full rounded-lg text-[13px]'>
                    <SelectValue placeholder='选择模型' />
                </SelectTrigger>
                <SelectContent className='border-input bg-secondary text-foreground'>
                    <SelectGroup>
                        {GPT_IMAGE_MODELS.map((model) => (
                            <SelectItem key={model} value={model} className='text-[13px] focus:bg-selected focus:text-primary'>{model}</SelectItem>
                        ))}
                    </SelectGroup>
                </SelectContent>
            </Select>
        </div>
    );
}

export function ComposerRequestOptions({
    idPrefix, n, setN, enableStreaming, setEnableStreaming, partialImages, setPartialImages,
    disabled, passwordRequired, hasPassword, onOpenPassword
}: {
    idPrefix: string;
    n: number[];
    setN: (value: number[]) => void;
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
            <div className='flex flex-col gap-3'>
                <div className='flex items-center justify-between text-[13px]'>
                    <Label htmlFor={`${idPrefix}-n-slider`}>生成张数</Label>
                    <span className='tabular-nums text-primary'>{n[0]} 张</span>
                </div>
                <Slider id={`${idPrefix}-n-slider`} aria-label='生成张数' min={1} max={10} step={1} value={n}
                    onValueChange={setN} disabled={disabled} />
            </div>
            <div className='flex flex-col gap-3'>
                <div className='flex items-center justify-between gap-3'>
                    <Label htmlFor={`${idPrefix}-streaming`} className='flex items-center gap-2.5 text-[13px]'>
                        <Checkbox id={`${idPrefix}-streaming`} checked={enableStreaming}
                            onCheckedChange={(checked) => setEnableStreaming(!!checked)}
                            disabled={disabled || n[0] > 1} />
                        实时预览
                    </Label>
                    <span className='text-[11px] text-muted-foreground'>{n[0] > 1 ? '仅支持单张生成' : '边生成，边预览'}</span>
                </div>
                {enableStreaming && (
                    <div className='flex flex-col gap-2.5 rounded-lg border border-border bg-surface-subtle p-3'>
                        <div className='flex items-center justify-between gap-3'>
                            <span className='text-xs text-muted-foreground'>预览张数</span>
                            <ToggleGroup type='single' value={String(partialImages)} disabled={disabled}
                                onValueChange={(value) => value && setPartialImages(Number(value) as 1 | 2 | 3)} aria-label='预览张数'
                                variant='outline' size='sm'>
                                {[1, 2, 3].map((count) => <ToggleGroupItem key={count} value={String(count)} aria-label={`${count} 张预览`}>{count}</ToggleGroupItem>)}
                            </ToggleGroup>
                        </div>
                        <p className='text-[11px] leading-5 text-muted-foreground'>每张预览额外消耗 100 个图像输出 token，按所选模型计费。</p>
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

export function ComposerFooter({ outputFormat, background, count, mode, isLoading, disabled }: {
    outputFormat: ImageOutputFormat; background: ImageBackground; count: number;
    mode: 'generate' | 'edit'; isLoading: boolean; disabled: boolean;
}) {
    const backgroundLabel = { auto: '自动背景', opaque: '不透明背景', transparent: '透明背景' }[background];
    return (
        <CardFooter className='flex shrink-0 flex-col items-stretch gap-2 border-t border-border px-4 pt-2.5! pb-2.5'>
            <p className='text-[11px] tracking-wide text-muted-foreground'>{outputFormat.toUpperCase()} · {backgroundLabel} · {count} 张</p>
            <Button type='submit' disabled={disabled} className='studio-primary h-[42px] w-full rounded-lg text-sm font-semibold'>
                {isLoading ? <Loader2 data-icon='inline-start' className='animate-spin' /> : <Sparkles data-icon='inline-start' />}
                {isLoading ? (mode === 'edit' ? '正在编辑…' : '正在生成…') : (mode === 'edit' ? '生成编辑结果' : '生成图片')}
            </Button>
            <p className='text-center text-[10px] leading-3.5 text-muted-foreground'>生成结果会自动保存</p>
        </CardFooter>
    );
}
