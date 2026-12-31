import { fitToWidth, readImageSize } from "./image-size.ts";
import {
  EASTERN,
  formatExportRange,
  groupByAddress,
  observationCategories,
  observationKindLabel,
  type AddressGroup,
  type ExportObservation,
  type SentryExportFilter,
} from "./sentry-export.ts";
import { buildZip, type ZipEntry } from "./zip.ts";

export const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const ZIP_TYPE = "application/zip";

const PAGE_WIDTH_PX = 672;
const PAGE_HEIGHT_PX = 720;
const EMU_PER_PX = 9525;

export interface BuiltDocx {
  filename: string;
  bytes: Uint8Array;
  contentType: typeof DOCX_TYPE;
}

function xml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    const map: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&apos;",
    };
    return map[char] ?? char;
  });
}

function formatDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("en-US", {
    timeZone: EASTERN,
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

function paragraph(text: string, style?: string): string {
  const styleXml = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : "";
  return `<w:p>${styleXml}<w:r><w:t xml:space="preserve">${xml(text)}</w:t></w:r></w:p>`;
}

function heading(text: string, style: "Title" | "Heading1" | "Heading2"): string {
  return paragraph(text, style);
}

function emptyPara(): string {
  return "<w:p/>";
}

function table(rows: string[][]): string {
  const body = rows
    .map((row, index) => {
      const cells = row
        .map((cell) => {
          const bold = index === 0 ? "<w:rPr><w:b/></w:rPr>" : "";
          return `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p><w:r>${bold}<w:t xml:space="preserve">${xml(cell)}</w:t></w:r></w:p></w:tc>`;
        })
        .join("");
      return `<w:tr>${cells}</w:tr>`;
    })
    .join("");
  return `<w:tbl>
    <w:tblPr>
      <w:tblW w:w="5000" w:type="pct"/>
      <w:tblBorders>
        <w:top w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
        <w:left w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
        <w:bottom w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
        <w:right w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
        <w:insideH w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
        <w:insideV w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
      </w:tblBorders>
    </w:tblPr>
    ${body}
  </w:tbl>`;
}

function drawing(relId: string, docId: number, widthPx: number, heightPx: number, name: string): string {
  const cx = widthPx * EMU_PER_PX;
  const cy = heightPx * EMU_PER_PX;
  return `<w:p><w:r><w:drawing>
    <wp:inline distT="0" distB="0" distL="0" distR="0">
      <wp:extent cx="${cx}" cy="${cy}"/>
      <wp:docPr id="${docId}" name="${xml(name)}"/>
      <a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
          <pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
            <pic:nvPicPr>
              <pic:cNvPr id="${docId}" name="${xml(name)}"/>
              <pic:cNvPicPr/>
            </pic:nvPicPr>
            <pic:blipFill>
              <a:blip r:embed="${relId}"/>
              <a:stretch><a:fillRect/></a:stretch>
            </pic:blipFill>
            <pic:spPr>
              <a:xfrm>
                <a:off x="0" y="0"/>
                <a:ext cx="${cx}" cy="${cy}"/>
              </a:xfrm>
              <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
            </pic:spPr>
          </pic:pic>
        </a:graphicData>
      </a:graphic>
    </wp:inline>
  </w:drawing></w:r></w:p>`;
}

function observationBlocks(
  entry: ExportObservation,
  imageRels: { relId: string; filename: string; bytes: Uint8Array }[],
  nextDocId: { value: number },
  tone: "combined" | "resident",
): string {
  const parts = [
    paragraph(formatDay(entry.createdAt), "Heading2"),
    paragraph(observationKindLabel(entry)),
  ];
  if (entry.kind === "disposition" && entry.sentryDescription) {
    parts.push(paragraph(`Open item: ${entry.sentryDescription}`));
  }
  parts.push(paragraph(entry.note.trim() || "No additional note."));
  if (entry.photoFiles.length === 0 && entry.photos.length > 0) {
    parts.push(paragraph("A photo was recorded with this observation but could not be included."));
  }
  for (const photo of entry.photoFiles) {
    const size = fitToWidth(readImageSize(photo.bytes), PAGE_WIDTH_PX, PAGE_HEIGHT_PX);
    const relId = `rId${imageRels.length + 10}`;
    const filename = `image${imageRels.length + 1}.jpg`;
    imageRels.push({ relId, filename, bytes: photo.bytes });
    nextDocId.value += 1;
    parts.push(drawing(relId, nextDocId.value, size.width, size.height, filename));
  }
  if (tone === "combined" && entry.photoFiles.length > 0) {
    parts.push(paragraph(`${entry.photoFiles.length} photo${entry.photoFiles.length === 1 ? "" : "s"} included.`));
  }
  return parts.join("");
}

function documentXml(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document
  xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    ${body}
    <w:sectPr>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/>
    </w:sectPr>
  </w:body>
</w:document>`;
}

function stylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:rPr><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Title">
    <w:name w:val="Title"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:b/><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:b/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:b/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>
  </w:style>
</w:styles>`;
}

function packDocx(body: string, images: { relId: string; filename: string; bytes: Uint8Array }[]): Uint8Array {
  const encoder = new TextEncoder();
  const imageRels = images
    .map(
      (image) =>
        `<Relationship Id="${image.relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${image.filename}"/>`,
    )
    .join("");
  const overrides = images
    .map((image) => `<Override PartName="/word/media/${image.filename}" ContentType="image/jpeg"/>`)
    .join("");
  const entries: ZipEntry[] = [
    {
      name: "[Content_Types].xml",
      data: encoder.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="jpg" ContentType="image/jpeg"/>
  <Default Extension="jpeg" ContentType="image/jpeg"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
  ${overrides}
</Types>`),
    },
    {
      name: "_rels/.rels",
      data: encoder.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`),
    },
    {
      name: "docProps/core.xml",
      data: encoder.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:title>Palma Vista HOA field observations</dc:title>
  <dc:creator>Palma Vista HOA</dc:creator>
</cp:coreProperties>`),
    },
    {
      name: "docProps/app.xml",
      data: encoder.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
  <Application>Palma Vista HOA</Application>
</Properties>`),
    },
    { name: "word/document.xml", data: encoder.encode(documentXml(body)) },
    { name: "word/styles.xml", data: encoder.encode(stylesXml()) },
    {
      name: "word/_rels/document.xml.rels",
      data: encoder.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  ${imageRels}
</Relationships>`),
    },
    ...images.map((image) => ({ name: `word/media/${image.filename}`, data: image.bytes })),
  ];
  return buildZip(entries);
}

function pageBreak(): string {
  return `<w:p><w:r><w:br w:type="page"/></w:r></w:p>`;
}

export function safeFileAddress(address: string): string {
  return address.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim() || "Address";
}

export function residentDocxFilename(address: string, day: string): string {
  return `${safeFileAddress(address)} - ${day}.docx`;
}

export function buildResidentDocx(group: AddressGroup, day: string): BuiltDocx {
  const images: { relId: string; filename: string; bytes: Uint8Array }[] = [];
  const nextDocId = { value: 1 };
  const observations = group.entries
    .map((entry) => observationBlocks(entry, images, nextDocId, "resident"))
    .join("");
  const body = [
    heading("Palma Vista Homeowners Association", "Title"),
    heading(group.address, "Heading1"),
    paragraph(`Property observations recorded ${day}.`),
    paragraph("This report describes conditions observed at this address."),
    emptyPara(),
    observations || paragraph("No observations are included for this address."),
    emptyPara(),
    paragraph("Palma Vista Homeowners Association"),
  ].join("");
  return {
    filename: residentDocxFilename(group.address, day),
    bytes: packDocx(body, images),
    contentType: DOCX_TYPE,
  };
}

export function buildCombinedDocx(options: {
  groups: AddressGroup[];
  filter: SentryExportFilter;
  generatedAt: string;
  part?: number;
  partCount?: number;
}): BuiltDocx {
  const images: { relId: string; filename: string; bytes: Uint8Array }[] = [];
  const nextDocId = { value: 1 };
  const entries = options.groups.flatMap((group) => group.entries);
  const range = formatExportRange(options.filter, entries);
  const partLabel =
    options.part && options.partCount && options.partCount > 1
      ? `Part ${options.part} of ${options.partCount}`
      : "";
  const summaryRows = [
    ["Address", "Observations", "Categories"],
    ...options.groups.map((group) => [
      group.address,
      String(group.entries.length),
      observationCategories(group.entries).join(", "),
    ]),
  ];
  const sections = options.groups
    .map((group) => {
      const observations = group.entries
        .map((entry) => observationBlocks(entry, images, nextDocId, "combined"))
        .join("");
      return `${heading(group.address, "Heading1")}${observations}`;
    })
    .join("");
  const body = [
    heading("Palma Vista HOA", "Title"),
    heading("Violation Observations for Sentry Management", "Heading1"),
    paragraph(`Date range: ${range}`),
    paragraph(`Observations: ${entries.length}`),
    paragraph(`Addresses: ${options.groups.length}`),
    paragraph(`Prepared ${formatDay(options.generatedAt)}`),
    partLabel ? paragraph(partLabel) : "",
    emptyPara(),
    heading("Summary", "Heading1"),
    options.groups.length ? table(summaryRows) : paragraph("No observations match this selection."),
    pageBreak(),
    sections || paragraph("No observations match this selection."),
  ].join("");
  const stamp = options.generatedAt.slice(0, 10);
  const suffix = partLabel ? `-part-${options.part}` : "";
  return {
    filename: `Palma Vista HOA - Sentry observations - ${stamp}${suffix}.docx`,
    bytes: packDocx(body, images),
    contentType: DOCX_TYPE,
  };
}

export function buildResidentZip(groups: AddressGroup[], day: string): { filename: string; bytes: Uint8Array } {
  const files = groups.map((group) => {
    const doc = buildResidentDocx(group, day);
    return { name: doc.filename, data: doc.bytes };
  });
  return {
    filename: `Palma Vista HOA - per address - ${day}.zip`,
    bytes: buildZip(files),
  };
}

export function groupsFromObservations(entries: ExportObservation[]): AddressGroup[] {
  return groupByAddress(entries);
}
