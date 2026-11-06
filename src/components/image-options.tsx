'use client';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Slider } from '@/components/ui/slider';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { EXTENDED_QUALITIES, supportsExtendedQuality, type GptImageModel, type ImageBackground, type ImageModeration, type ImageOutputFormat, type ImageQuality } from '@/lib/models';
import { CUSTOM_SIZE_EDGE_MULTIPLE, CUSTOM_SIZE_MAX_EDGE, getPresetTooltip, type SizePreset, type SizeValidation } from '@/lib/size-utils';
import { ChevronDown, RectangleHorizontal, RectangleVertical, Scan, Square } from 'lucide-react';
import * as React from 'react';

type ImageOptionsProps = {
    /** Prefix for every element id, so the generate and edit forms (both mounted) never share an id. */
    idPrefix: string;
    advancedContent?: React.ReactNode;
    model: GptImageModel;
    disabled: boolean;
    size: SizePreset;
    setSize: React.Dispatch<React.SetStateAction<SizePreset>>;
    customWidth: number;
    setCustomWidth: React.Dispatch<React.SetStateAction<number>>;
    customHeight: number;
    setCustomHeight: React.Dispatch<React.SetStateAction<number>>;
    sizeValidation: SizeValidation;
    quality: ImageQuality;
    setQuality: React.Dispatch<React.SetStateAction<ImageQuality>>;
    background: ImageBackground;
    setBackground: React.Dispatch<React.SetStateAction<ImageBackground>>;
    outputFormat: ImageOutputFormat;
    setOutputFormat: React.Dispatch<React.SetStateAction<ImageOutputFormat>>;
    compression: number[];
    setCompression: React.Dispatch<React.SetStateAction<number[]>>;
    moderation: ImageModeration;
    setModeration: React.Dispatch<React.SetStateAction<ImageModeration>>;
};

const SIZE_OPTIONS = [
    { value: 'auto', label: '自动', Icon: Scan },
    { value: 'square', label: '1:1', Icon: Square },
    { value: 'landscape', label: '3:2', Icon: RectangleHorizontal },
    { value: 'portrait', label: '2:3', Icon: RectangleVertical }
] as const;

const QUALITY_OPTIONS = [
    { value: 'auto', label: '自动' },
    { value: 'low', label: '低' },
    { value: 'medium', label: '中' },
    { value: 'high', label: '高' },
    { value: 'xhigh', label: '超高' },
    { value: 'max', label: '最高' }
] as const;

function OptionSegments({ label, value, onChange, options, disabled }: {
    label: string;
    value: string;
    onChange: (value: string) => void;
    options: readonly { value: string; label: string }[];
    disabled: boolean;
}) {
    return (
        <ToggleGroup type='single' value={value} onValueChange={(next) => next && onChange(next)}
            disabled={disabled} aria-label={label} className='w-full gap-0 rounded-lg border border-border bg-secondary p-0.5'>
            {options.map((option) => (
                <ToggleGroupItem key={option.value} value={option.value} aria-label={option.label}
                    className='h-8 min-w-0 rounded-md! px-1 text-xs font-normal text-muted-foreground hover:bg-accent hover:text-foreground data-[state=on]:bg-selected data-[state=on]:text-selected-foreground data-[state=on]:ring-1 data-[state=on]:ring-selected-border'>
                    {option.label}
                </ToggleGroupItem>
            ))}
        </ToggleGroup>
    );
}

export function ImageOptions({
    idPrefix, model, disabled, size, setSize, customWidth, setCustomWidth,
    customHeight, setCustomHeight, sizeValidation, quality, setQuality,
    background, setBackground, outputFormat, setOutputFormat, compression,
    setCompression, moderation, setModeration, advancedContent
}: ImageOptionsProps) {
    const id = (suffix: string) => `${idPrefix}-${suffix}`;
    const showExtendedQuality = supportsExtendedQuality(model);
    const showCompression = outputFormat === 'jpeg' || outputFormat === 'webp';

    // Keep this component mounted when advanced settings are collapsed.
    React.useEffect(() => {
        if (!showExtendedQuality && EXTENDED_QUALITIES.includes(quality)) {
            setQuality('auto');
        }
    }, [showExtendedQuality, quality, setQuality]);

    return (
        <>
            <div className='flex flex-col gap-2'>
                <div className='flex items-center justify-between'>
                    <span className='text-[13px] font-medium text-foreground'>画面尺寸</span>
                    <Button type='button' variant='ghost' size='sm' disabled={disabled}
                        onClick={() => setSize(size === 'custom' ? 'auto' : 'custom')}
                        aria-expanded={size === 'custom'} aria-controls={id('custom-size')}
                        className='h-auto px-0 py-0.5 text-[11px] font-normal text-muted-foreground hover:bg-transparent hover:text-primary'>
                        {size === 'custom' ? '收起自定义' : '自定义'}
                    </Button>
                </div>
                <ToggleGroup type='single' value={size} onValueChange={(value) => value && setSize(value as SizePreset)}
                    disabled={disabled} aria-label='画面尺寸' className='grid w-full grid-cols-4 gap-2'>
                    {SIZE_OPTIONS.map(({ value, label, Icon }) => (
                        <ToggleGroupItem key={value} value={value} aria-label={value === 'auto' ? '自动尺寸' : `${label} 画面尺寸`}
                            title={getPresetTooltip(value) ?? '由模型决定适合的尺寸'}
                            className='h-[58px] flex-col gap-1 rounded-lg! border border-border bg-secondary px-1 text-xs font-normal text-muted-foreground hover:border-selected-border hover:bg-accent hover:text-foreground data-[state=on]:border-selected-border data-[state=on]:bg-selected data-[state=on]:text-selected-foreground data-[state=on]:ring-1 data-[state=on]:ring-selected-border/20'>
                            <Icon className='size-4.5' />
                            {label}
                        </ToggleGroupItem>
                    ))}
                </ToggleGroup>
                {size === 'custom' && (
                    <div id={id('custom-size')} className='flex flex-col gap-2.5 rounded-lg border border-border bg-surface-subtle p-3'>
                        <div className='grid grid-cols-2 gap-3'>
                            <div className='flex flex-col gap-1.5'>
                                <Label htmlFor={id('custom-width')} className='text-xs text-muted-foreground'>宽度（像素）</Label>
                                <Input id={id('custom-width')} type='number' min={CUSTOM_SIZE_EDGE_MULTIPLE} max={CUSTOM_SIZE_MAX_EDGE}
                                    step={CUSTOM_SIZE_EDGE_MULTIPLE} value={customWidth} disabled={disabled}
                                    aria-invalid={!sizeValidation.valid} aria-describedby={id('size-guidance')}
                                    onChange={(event) => setCustomWidth(parseInt(event.target.value, 10) || 0)} className='studio-input h-9' />
                            </div>
                            <div className='flex flex-col gap-1.5'>
                                <Label htmlFor={id('custom-height')} className='text-xs text-muted-foreground'>高度（像素）</Label>
                                <Input id={id('custom-height')} type='number' min={CUSTOM_SIZE_EDGE_MULTIPLE} max={CUSTOM_SIZE_MAX_EDGE}
                                    step={CUSTOM_SIZE_EDGE_MULTIPLE} value={customHeight} disabled={disabled}
                                    aria-invalid={!sizeValidation.valid} aria-describedby={id('size-guidance')}
                                    onChange={(event) => setCustomHeight(parseInt(event.target.value, 10) || 0)} className='studio-input h-9' />
                            </div>
                        </div>
                        <p id={id('size-guidance')} role={!sizeValidation.valid ? 'alert' : undefined}
                            className={!sizeValidation.valid ? 'text-[11px] leading-5 text-danger-text' : 'text-[11px] leading-5 text-muted-foreground'}>
                            {!sizeValidation.valid ? sizeValidation.reason : `宽高为 ${CUSTOM_SIZE_EDGE_MULTIPLE} 的倍数，最长边不超过 ${CUSTOM_SIZE_MAX_EDGE} 像素。`}
                        </p>
                    </div>
                )}
            </div>

            <div className='flex flex-col gap-2'>
                <span className='text-[13px] font-medium text-foreground'>画质</span>
                <OptionSegments label='画质' value={quality} onChange={(value) => setQuality(value as ImageQuality)}
                    options={showExtendedQuality ? QUALITY_OPTIONS : QUALITY_OPTIONS.slice(0, 4)} disabled={disabled} />
            </div>

            <details className='group'>
                <summary className='flex cursor-pointer list-none items-center gap-2 py-1 text-[13px] text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden'>
                    <ChevronDown className='size-3.5 transition-transform group-open:rotate-180' />
                    更多参数
                </summary>
                <div className='mt-3 flex flex-col gap-4 border-t border-border pt-4 pb-1'>
                    {advancedContent}
                    <div className='flex flex-col gap-2'>
                        <span className='text-[13px]'>背景</span>
                        <OptionSegments label='背景' value={background} onChange={(value) => setBackground(value as ImageBackground)}
                            options={[{ value: 'auto', label: '自动' }, { value: 'opaque', label: '不透明' }, { value: 'transparent', label: '透明' }]} disabled={disabled} />
                    </div>
                    <div className='flex flex-col gap-2'>
                        <span className='text-[13px]'>输出格式</span>
                        <OptionSegments label='输出格式' value={outputFormat} onChange={(value) => setOutputFormat(value as ImageOutputFormat)}
                            options={[{ value: 'png', label: 'PNG' }, { value: 'jpeg', label: 'JPEG' }, { value: 'webp', label: 'WebP' }]} disabled={disabled} />
                    </div>
                    {showCompression && (
                        <div className='flex flex-col gap-3'>
                            <div className='flex items-center justify-between text-[13px]'>
                                <Label htmlFor={id('compression-slider')}>压缩参数</Label>
                                <span className='tabular-nums text-primary'>{compression[0]}%</span>
                            </div>
                            <Slider id={id('compression-slider')} aria-label='压缩参数' min={0} max={100} step={1}
                                value={compression} onValueChange={setCompression} disabled={disabled} />
                        </div>
                    )}
                    <div className='flex flex-col gap-2'>
                        <span className='text-[13px]'>内容审核</span>
                        <OptionSegments label='内容审核' value={moderation} onChange={(value) => setModeration(value as ImageModeration)}
                            options={[{ value: 'auto', label: '自动' }, { value: 'low', label: '低' }]} disabled={disabled} />
                    </div>
                </div>
            </details>
        </>
    );
}
