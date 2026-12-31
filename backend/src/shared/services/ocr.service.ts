import { createWorker } from 'tesseract.js';
import { logger } from '../../core/logger/logger';

export class OcrService {
  /**
   * Processes a base64 Data URI or buffer of an uploaded document to extract text.
   * @param imageSource The image buffer, base64 string, or URL to parse
   * @returns The extracted raw text string plus Tesseract's confidence score (0-100)
   */
  public async extractTextFromIdentityDocument(imageSource: string | Buffer): Promise<{ text: string; confidence: number }> {
    const worker = await createWorker('eng');

    try {
      logger.info('Starting OCR extraction on identity document...');
      const { data: { text, confidence } } = await worker.recognize(imageSource);
      logger.info({ confidence }, 'Finished OCR extraction');

      // Strip non-English/non-printable characters (like Amharic letters interpreted as noise)
      // Keep basic Latin characters, numbers, and common punctuation
      const cleanedText = text.replace(/[^\x20-\x7E\n]/g, '');

      return { text: cleanedText, confidence };
    } catch (error) {
      logger.error({ error }, 'OCR Extraction failed');
      throw error;
    } finally {
      await worker.terminate();
    }
  }

  /**
   * Reads Full Name, ID number and Date of Birth where the document labels them.
   *
   * Reception's form is filled from this, so a field the text doesn't clearly give stays empty for a person to type. It used to fall back on the first
   * line of capitals (a card's heading became the visitor's name), any date (the day of issue became the birthday) and any long number.
   */
  public parseIdentityFields(text: string): { full_name?: string; id_number?: string; dob?: string } {
    const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 2);
    const result: { full_name?: string; id_number?: string; dob?: string } = {};

    // ID Number patterns (Passport, National ID, Examplelandn Digital ID, etc.)
    // Support 16-digit blocks (Examplelandn) and standard 6-12 char alphanumeric IDs
    const LABELS = /\b(?:FULL NAME|GIVEN NAMES?|SURNAME|NAME|HOLDER|DATE OF BIRTH|BIRTH|DOB|SEX|GENDER|NATIONALITY|PASSPORT|IDENTITY|NATIONAL ID|CARD NO|ID NO|ISSUED?|EXPIR\w*|ADDRESS|PHONE)\b/;
    lines.forEach((line, index) => {
      const upperLine = line.toUpperCase();
      // Many cards print the label on one line and the value on the next
      const nextLine = (lines[index + 1] ?? '').toUpperCase();
      const below = LABELS.test(nextLine) ? '' : nextLine;

      // 1. ID number: after its label, and with digits in it ("NO" also begins ordinary words)
      const idMatch = upperLine.match(/\b(?:ID NO|CARD NO|PASSPORT NO|NATIONAL ID|IDENTITY|PASSPORT|ID|NO)\b\.?\s*(?::|#|NO\b\.?)?\s*:?\s*([A-Z0-9\s-]{6,25})$/)
        ?? (/^(?:ID NO|CARD NO|PASSPORT NO|NATIONAL ID|ID NUMBER|PASSPORT NUMBER)\.?\s*:?$/.test(upperLine) ? below.match(/^([A-Z0-9\s-]{6,25})$/) : null);
      if (idMatch && !result.id_number) {
        const cleaned = idMatch[1].replace(/[\s-]/g, '').trim();
        if (cleaned.length >= 6 && (cleaned.match(/\d/g) ?? []).length >= 4) result.id_number = cleaned;
      }

      // 2. Name: after its label (including multi-part names)
      const nameMatch = upperLine.match(/\b(?:FULL NAME|GIVEN NAMES?|SURNAME|NAME|HOLDER)\b\s*:?\s*([A-Z\s.-]{4,50})$/)
        ?? (/^(?:FULL NAME|NAME|HOLDER)\s*:?$/.test(upperLine) ? below.match(/^([A-Z\s.-]{4,50})$/) : null);
      if (nameMatch && !result.full_name) {
        const potentialName = nameMatch[1].trim();
        // Names usually have at least one space and are mostly letters; "NAME OF ISSUING OFFICE" names no person
        if (potentialName.split(' ').length >= 2 && !/^(?:OF|AND)\b/.test(potentialName)) {
          result.full_name = potentialName;
        }
      }

      // 3. Date of birth: after its label
      const DATE = /(\d{4}[/-]\w{3,9}[/-]\d{2}|\d{2}[/-]\d{2}[/-]\d{4}|\d{4}[/-]\d{2}[/-]\d{2})/;
      if (!result.dob && /\b(?:DOB|BIRTH)\b/.test(upperLine)) {
        const dobMatch = upperLine.slice(upperLine.search(/\b(?:DOB|BIRTH)\b/)).match(DATE) ?? below.match(DATE);
        if (dobMatch) result.dob = dobMatch[1].trim();
      }
    });

    if (!result.id_number) {
      // The national ID prints its 16 digits in groups and without a label (e.g., 106436 7042 548 3140): that shape is unmistakable
      const sixteenDigitMatch = text.match(/(?<!\d)\d{4,6}[ \t]+\d{4}[ \t]+\d{3,4}[ \t]+\d{4}(?!\d)/);
      if (sixteenDigitMatch) result.id_number = sixteenDigitMatch[0].replace(/\s+/g, '');
    }

    // Final cleanup: remove trailing noise often found in OCR
    if (result.full_name) {
      result.full_name = result.full_name.replace(/\s(ar|e|at|no|is)$|[\d:;]/gi, '').trim();
    }

    return result;
  }

  /**
   * Validates that every significant part of the supplied name appears as a whole word in the OCR extracted text.
   */
  public validateNameAgainstDocument(expectedFullName: string, extractedText: string): boolean {
    if (!extractedText || !expectedFullName) return false;

    // Normalize text: remove punctuation, make upper case
    const normalizedText = extractedText.replace(/[^\w\s]/gi, '').toUpperCase();

    const parts = expectedFullName.replace(/[^\w\s]/gi, '').toUpperCase().split(/\s+/).filter(p => p.length > 2);
    if (parts.length === 0) return false;

    // Whole-word matching of EVERY significant name part: substring matching
    // let "JOHN" pass against "JOHNSON", verifying someone else's document.
    const documentWords = new Set(normalizedText.split(/\s+/).filter(Boolean));
    return parts.every(part => documentWords.has(part));
  }

  /**
   * Checks if a name appears on a "Watchlist" (currently checking for SUSPENDED users).
   */
  public async checkWatchlist(name: string): Promise<{ alerted: boolean; reason?: string }> {
    const { User } = require('../../infrastructure/database/models');
    const { Op } = require('sequelize');

    const suspendedUser = await User.findOne({
      where: {
        full_name: { [Op.iLike]: `%${name}%` },
        status: 'SUSPENDED'
      }
    });

    if (suspendedUser) {
      return { alerted: true, reason: 'User account is currently SUSPENDED/BANNED' };
    }

    return { alerted: false };
  }
}
