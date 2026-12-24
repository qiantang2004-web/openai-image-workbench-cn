'use client';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import {
    EXTENDED_QUALITIES,
    supportsExtendedQuality,
    type GptImageModel,
    type ImageBackground,
    type ImageModeration,
    type ImageOutputFormat,
    type ImageQuality
} from '@/lib/models';
import {
    CUSTOM_SIZE_EDGE_MULTIPLE,
    CUSTOM_SIZE_MAX_EDGE,
    getPresetDimensions,
    getPresetTooltip,
    type SizePreset,
    type SizeValidation
} from '@/lib/size-utils';
import {
    ArrowLeftRight,
    ChevronDown,
    Minus,
    Plus,
    RectangleHorizontal,
    RectangleVertical,
    Scan,
    Settings2,
    SlidersHorizontal,
    Square
} from 'lucide-react';
import * as React from 'react';

type ImageOptionsProps = {
    /** Prefix for every element id, so the generate and edit forms (both mounted) never share an id. */
    idPrefix: string;
    advancedContent?: React.ReactNode;
    n: number[];
    setN: (value: number[]) => void;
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
    { value: 'auto', label: '自动', icon: Scan },
    { value: 'square', label: '1:1', icon: Square },
    { value: 'landscape', label: '3:2', icon: RectangleHorizontal },
    { value: 'portrait', label: '2:3', icon: RectangleVertical }
] as const;

const QUALITY_OPTIONS = [
    { value: 'auto', label: '自动' },
    { value: 'low', label: '低' },
    { value: 'medium', label: '中' },
    { value: 'high', label: '高' },
    { value: 'xhigh', label: '超高' },
    { value: 'max', label: '最高' }
] as const;

function OptionSegments({
    label,
    value,
    onChange,
    options,
    disabled
}: {
    label: string;
    value: string;
    onChange: (value: string) => void;
    options: readonly { value: string; label: string }[];
    disabled: boolean;
}) {
    return (
        <ToggleGroup
            type='single'
            value={value}
            onValueChange={(next) => next && onChange(next)}
            disabled={disabled}
            aria-label={label}
            size='sm'
            className='w-full'>
            {options.map((option) => (
                <ToggleGroupItem key={option.value} value={option.value} aria-label={option.label} className='px-1'>
                    {option.label}
                </ToggleGroupItem>
            ))}
        </ToggleGroup>
    );
}

export function ImageOptions({
    idPrefix,
    n,
    setN,
    model,
    disabled,
    size,
    setSize,
    customWidth,
    setCustomWidth,
    customHeight,
    setCustomHeight,
    sizeValidation,
    quality,
    setQuality,
    background,
    setBackground,
    outputFormat,
    setOutputFormat,
    compression,
    setCompression,
    moderation,
    setModeration,
    advancedContent
}: ImageOptionsProps) {
    const id = (suffix: string) => `${idPrefix}-${suffix}`;
    const dimensions = getPresetDimensions(size);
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
            <div className='studio-field'>
                <div className='studio-label-line'>
                    <span>画面尺寸</span>
                    <small>
                        {dimensions
                            ? dimensions.replace('x', ' × ') + ' px'
                            : size === 'custom'
                              ? '自定义像素'
                              : '由模型决定'}
                    </small>
                </div>
                <div className='studio-sizes'>
                    <ToggleGroup
                        type='single'
                        value={size}
                        onValueChange={(value) => value && setSize(value as SizePreset)}
                        disabled={disabled}
                        aria-label='画面尺寸'>
                        {SIZE_OPTIONS.map(({ value, label, icon: Icon }) => (
                            <ToggleGroupItem
                                key={value}
                                value={value}
                                aria-label={value === 'auto' ? '自动尺寸' : `${label} 画面尺寸`}
                                title={getPresetTooltip(value) ?? '由模型决定适合的尺寸'}>
                                <Icon aria-hidden />
                                {label}
                            </ToggleGroupItem>
                        ))}
                    </ToggleGroup>
                    <Button
                        type='button'
                        variant='outline'
                        disabled={disabled}
                        onClick={() => setSize(size === 'custom' ? 'auto' : 'custom')}
                        aria-expanded={size === 'custom'}
                        aria-controls={id('custom-size')}>
                        <Settings2 />
                        自定义
                    </Button>
                </div>
                {size === 'custom' && (
                    <div id={id('custom-size')} className='studio-appear'>
                        <div className='studio-dimensions'>
                            <Label htmlFor={id('custom-width')} className='flex-col items-start'>
                                宽度（像素）
                                <Input
                                    id={id('custom-width')}
                                    type='number'
                                    inputMode='numeric'
                                    min={CUSTOM_SIZE_EDGE_MULTIPLE}
                                    max={CUSTOM_SIZE_MAX_EDGE}
                                    step={CUSTOM_SIZE_EDGE_MULTIPLE}
                                    value={customWidth || ''}
                                    disabled={disabled}
                                    aria-invalid={!sizeValidation.valid}
                                    aria-describedby={id('size-guidance')}
                                    onChange={(event) => setCustomWidth(Number(event.target.value))}
                                />
                            </Label>
                            <Button
                                type='button'
                                variant='ghost'
                                size='icon'
                                aria-label='交换宽高'
                                disabled={disabled || customWidth === customHeight}
                                onClick={() => {
                                    setCustomWidth(customHeight);
                                    setCustomHeight(customWidth);
                                }}>
                                <ArrowLeftRight />
                            </Button>
                            <Label htmlFor={id('custom-height')} className='flex-col items-start'>
                                高度（像素）
                                <Input
                                    id={id('custom-height')}
                                    type='number'
                                    inputMode='numeric'
                                    min={CUSTOM_SIZE_EDGE_MULTIPLE}
                                    max={CUSTOM_SIZE_MAX_EDGE}
                                    step={CUSTOM_SIZE_EDGE_MULTIPLE}
                                    value={customHeight || ''}
                                    disabled={disabled}
                                    aria-invalid={!sizeValidation.valid}
                                    aria-describedby={id('size-guidance')}
                                    onChange={(event) => setCustomHeight(Number(event.target.value))}
                                />
                            </Label>
                        </div>
                        <p
                            id={id('size-guidance')}
                            role={!sizeValidation.valid ? 'alert' : undefined}
                            className={
                                sizeValidation.valid
                                    ? 'text-muted-foreground mt-2 text-xs leading-5'
                                    : 'text-danger-text mt-2 text-xs leading-5'
                            }>
                            {sizeValidation.valid
                                ? `宽高需为 ${CUSTOM_SIZE_EDGE_MULTIPLE} 的倍数，最长边 ${CUSTOM_SIZE_MAX_EDGE} px。`
                                : sizeValidation.reason}
                        </p>
                    </div>
                )}
            </div>
            <div className='studio-quality-count'>
                <div className='studio-field'>
                    <Label htmlFor={id('quality')}>画质</Label>
                    <Select
                        value={quality}
                        onValueChange={(value) => setQuality(value as ImageQuality)}
                        disabled={disabled}>
                        <SelectTrigger id={id('quality')} className='w-full'>
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectGroup>
                                {(showExtendedQuality ? QUALITY_OPTIONS : QUALITY_OPTIONS.slice(0, 4)).map((option) => (
                                    <SelectItem key={option.value} value={option.value}>
                                        {option.label}
                                    </SelectItem>
                                ))}
                            </SelectGroup>
                        </SelectContent>
                    </Select>
                </div>

                <div className='studio-field studio-quantity'>
                    <div className='studio-label-line'>
                        <span id={id('n-label')}>生成张数</span>
                        <span className='text-selected-foreground text-sm font-medium tabular-nums'>{n[0]} 张</span>
                    </div>
                    <div className='studio-count-buttons'>
                        <Button
                            type='button'
                            variant='secondary'
                            size='icon'
                            aria-label='减少生成张数'
                            title={n[0] === 1 ? '最少生成 1 张' : '减少生成张数'}
                            disabled={disabled || n[0] === 1}
                            onClick={() => setN([n[0] - 1])}>
                            <Minus />
                        </Button>
                        <Slider
                            id={id('n-slider')}
                            aria-labelledby={id('n-label')}
                            aria-valuetext={`${n[0]} 张`}
                            min={1}
                            max={10}
                            step={1}
                            value={n}
                            onValueChange={setN}
                            disabled={disabled}
                        />
                        <Button
                            type='button'
                            variant='secondary'
                            size='icon'
                            aria-label='增加生成张数'
                            title={n[0] === 10 ? '最多生成 10 张' : '增加生成张数'}
                            disabled={disabled || n[0] === 10}
                            onClick={() => setN([n[0] + 1])}>
                            <Plus />
                        </Button>
                    </div>
                </div>
            </div>
            <details
                className='studio-advanced'
                onToggle={(event) => {
                    const details = event.currentTarget;
                    const scroll = details.closest('.studio-form-scroll');
                    if (details.open && scroll) scroll.scrollTop = details.offsetTop;
                }}>
                <summary className='studio-disclosure'>
                    <SlidersHorizontal />
                    更多参数
                    <ChevronDown />
                </summary>
                <div className='studio-advanced-body'>
                    {advancedContent}
                    <div className='studio-field'>
                        <span className='studio-field-name'>背景</span>
                        <OptionSegments
                            label='背景'
                            value={background}
                            onChange={(value) => {
                                setBackground(value as ImageBackground);
                                if (value === 'transparent' && outputFormat === 'jpeg') setOutputFormat('png');
                            }}
                            options={[
                                { value: 'auto', label: '自动' },
                                { value: 'opaque', label: '不透明' },
                                { value: 'transparent', label: '透明' }
                            ]}
                            disabled={disabled}
                        />
                    </div>
                    <div className='studio-field'>
                        <span className='studio-field-name'>输出格式</span>
                        <OptionSegments
                            label='输出格式'
                            value={outputFormat}
                            onChange={(value) => {
                                setOutputFormat(value as ImageOutputFormat);
                                if (value === 'jpeg' && background === 'transparent') setBackground('opaque');
                            }}
                            options={[
                                { value: 'png', label: 'PNG' },
                                { value: 'jpeg', label: 'JPEG' },
                                { value: 'webp', label: 'WebP' }
                            ]}
                            disabled={disabled}
                        />
                        <p className='text-muted-foreground text-xs'>
                            {outputFormat === 'jpeg'
                                ? 'JPEG 不支持透明背景。选择透明将切换到 PNG。'
                                : background === 'transparent'
                                  ? '透明背景支持 PNG 和 WebP。选择 JPEG 将切换到不透明。'
                                  : '需要透明背景时，请使用 PNG 或 WebP。'}
                        </p>
                    </div>
                    {showCompression && (
                        <div className='studio-field studio-appear'>
                            <div className='studio-label-line'>
                                <span id={id('compression-label')}>压缩质量</span>
                                <span className='text-primary tabular-nums'>{compression[0]}%</span>
                            </div>
                            <Slider
                                id={id('compression-slider')}
                                aria-labelledby={id('compression-label')}
                                aria-valuetext={`${compression[0]}%`}
                                min={0}
                                max={100}
                                step={1}
                                value={compression}
                                onValueChange={setCompression}
                                disabled={disabled}
                            />
                        </div>
                    )}
                    <div className='studio-field'>
                        <span className='studio-field-name'>内容审核</span>
                        <OptionSegments
                            label='内容审核'
                            value={moderation}
                            onChange={(value) => setModeration(value as ImageModeration)}
                            options={[
                                { value: 'auto', label: '自动' },
                                { value: 'low', label: '低' }
                            ]}
                            disabled={disabled}
                        />
                    </div>
                </div>
            </details>
        </>
    );
}
