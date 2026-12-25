import { strict as assert } from 'node:assert';

import type { FakeChat } from '../../paios/fake-telegram.js';
import {
    classed,
    elementsIn,
    formOf,
    heightOf,
    leaksOf,
    phone,
    readDrawing,
    readPage,
    sectionsOf,
    textIn,
    type PageElement,
} from '../../paios/report-page.js';
import { chatName, type Happened, type Observation } from './assistant-world.js';

/** One part of a report as a model writes it, from the note that holds the words. */
export interface ReportedPart {
    heading: string;
    details: string;
    words: string;
    date?: string;
}

/** Answers with a report on the numbered notes the model was given. */
export function reportFrom(parts: readonly ReportedPart[], text: string): string {
    const notes = [...text.matchAll(/^(\d+)\. (.*)$/gm)];
    const found = parts.flatMap(({ words, ...part }) => {
        const numbers = notes
            .filter(([, , line = '']) => line.includes(words))
            .map(([, number = '']) => number);
        return numbers.length === 0 ? [] : [{ ...part, numbers }];
    });
    if (found.length === 0) {
        return JSON.stringify({ holds: 'no', title: '' });
    }
    return JSON.stringify({
        holds: 'yes',
        title: 'Our trip',
        overview: 'What we settled so far.',
        ...Object.fromEntries(
            found.flatMap(({ heading, details, date, numbers }, index) => {
                const slot = String(index + 1);
                return [
                    [`heading${slot}`, heading],
                    [`details${slot}`, details],
                    [`notes${slot}`, numbers.slice(0, 5).join(', ')],
                    ...(date === undefined ? [] : [[`date${slot}`, date]]),
                ];
            }),
        ),
    });
}

/** A chart as a model asks for it; each point comes from the note that holds the words. */
export interface ModelledChart {
    title: string;
    xTitle: string;
    yTitle: string;
    points: { label: string; values: string; words: string }[];
}

/** Answers with a chart of the numbered notes the model was given. */
export function chartFrom(chart: ModelledChart | undefined, text: string): string {
    const notes = [...text.matchAll(/^(\d+)\. (.*)$/gm)];
    const points = (chart?.points ?? []).flatMap(({ label, values, words }) => {
        const note = notes.find(([, , line = '']) => line.includes(words));
        return note === undefined ? [] : [{ label, values, notes: note[1] ?? '' }];
    });
    return JSON.stringify({
        holds: points.length === 0 ? 'no' : 'yes',
        kind: 'bars',
        title: chart?.title ?? '',
        x_title: chart?.xTitle ?? '',
        y_title: chart?.yTitle ?? '',
        ...Object.fromEntries(
            points.flatMap((point, index) =>
                Object.entries(point).map(([name, value]) => [
                    `${name}${String(index + 1)}`,
                    value,
                ]),
            ),
        ),
    });
}

/** What was drawn, and the image that came of it. */
export interface Painting {
    svg: string;
    base64: string;
}

/** The only image that was sent, as the drawing it was made from. */
function drawingIn({ images, paintings }: Happened): PageElement {
    const [image, ...others] = images;
    assert.ok(image !== undefined, 'no image was sent');
    assert.equal(others.length, 0);
    const painting = paintings.find(({ base64 }) => base64 === image.base64);
    assert.ok(painting !== undefined, 'the image is not one that was painted');
    return readDrawing(painting.svg);
}

const pngStart = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The only file that was sent, as a page. */
function pageIn({ files }: Happened): PageElement {
    const [file, ...others] = files;
    assert.ok(file !== undefined, 'no file was sent');
    assert.equal(others.length, 0);
    return readPage(file.content);
}

function detailsIn(page: PageElement): PageElement[] {
    return elementsIn(page).filter(({ tag }) => tag === 'details');
}

export const sendingImage: Observation = ({ images }) => {
    const isImage = images.every(({ mediaType, base64 }) => {
        const start = Buffer.from(base64, 'base64').subarray(0, pngStart.length);
        return mediaType === 'image/png' && start.equals(pngStart);
    });
    const places = [...new Set(images.map(({ chatId }) => chatName(chatId)))].join(', ');
    return isImage ? [`the bot sends ${String(images.length)} image to ${places}`] : [];
};

export const chartingPoints: Observation = (happened) => [
    `the chart has ${String(classed(drawingIn(happened), 'point').length)} data points`,
];

export const namingAxes: Observation = (happened) => {
    const drawing = drawingIn(happened);
    const isNamed = ['title', 'x-title', 'y-title'].every((kind) => {
        const written = classed(drawing, kind).map(textIn).join(' ');
        return written.trim() !== '';
    });
    return isNamed ? ['the chart has a title and labelled axes'] : [];
};

export const sendingFile: Observation = ({ files, images }) => {
    if (files.length === 0 && images.length === 0) {
        return ['the bot sends no file'];
    }
    const kinds = files.map(({ name, mediaType }) =>
        name.endsWith('.html') && mediaType === 'text/html' ? 'HTML file' : mediaType,
    );
    const places = [...new Set(files.map(({ chatId }) => chatName(chatId)))].join(', ');
    return [`the bot sends ${String(files.length)} ${[...new Set(kinds)].join(', ')} to ${places}`];
};

export const standingAlone: Observation = (happened) =>
    leaksOf(pageIn(happened)).length === 0
        ? ['the file opens without a network connection', 'the file loads nothing from another host']
        : [];

export const showingStages: Observation = (happened) => {
    const stages = sectionsOf(pageIn(happened));
    const expand = stages.every((stage) => {
        const [body] = classed(stage, 'body');
        return (
            stage.tag === 'details' &&
            !stage.attributes.has('open') &&
            body !== undefined &&
            textIn(body).trim() !== ''
        );
    });
    return [
        `the report shows ${String(stages.length)} top-level stages`,
        ...(expand ? ['each stage expands to show its details'] : []),
    ];
};

export const takingForm: Observation = (happened) => [
    `the report form is: ${String(formOf(pageIn(happened)))}`,
];

export const stayingCompact: Observation = (happened) => {
    const page = pageIn(happened);
    const limit = 2 * phone.height;
    const isCollapsed =
        heightOf(page, { unfolded: true }) > limit &&
        detailsIn(page).some(({ attributes }) => !attributes.has('open'));
    return [
        ...(heightOf(page) <= limit ? ['the report is at most 2 screens tall on a phone'] : []),
        ...(isCollapsed ? ['details beyond that are collapsed'] : []),
    ];
};

/** Looks every listed source up in the store. */
export function tracingTo(chat: FakeChat): Observation {
    return (happened) => {
        const page = pageIn(happened);
        const sources = classed(page, 'source');
        const isTraced = sources.every((source) => {
            const words = classed(source, 'quote').map(textIn).join('');
            return happened.rows.some(
                ({ chatId, text, authorName }) =>
                    chatId === String(chat.id) &&
                    text === words &&
                    textIn(source).includes(`${authorName ?? 'unknown author'}, `),
            );
        });
        return [
            ...(classed(page, 'sources').length === 1 && sources.length > 0
                ? ['the report has a sources section']
                : []),
            ...(isTraced
                ? [`every source is a message in ${chatName(String(chat.id))} or a web link`]
                : []),
        ];
    };
}
