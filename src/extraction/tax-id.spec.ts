import { describe, expect, it } from 'vitest';
import {
  isValidCnpj,
  isValidCpf,
  isValidTaxId,
  normalizeTaxId,
  taxIdDigits,
} from './tax-id.js';

describe('tax ids', () => {
  it('keeps only the digits', () => {
    expect(taxIdDigits('12.184.807/0001-00')).toBe('12184807000100');
  });

  it('accepts a CNPJ with the right check digits, formatted or not', () => {
    expect(isValidCnpj('21.154.554/0001-13')).toBe(true);
    expect(isValidCnpj('21154554000113')).toBe(true);
  });

  it('rejects a CNPJ with a wrong digit, the wrong length or one repeated digit', () => {
    expect(isValidCnpj('21154554000114')).toBe(false);
    expect(isValidCnpj('2115455400011')).toBe(false);
    expect(isValidCnpj('11111111111111')).toBe(false);
  });

  it('accepts an alphanumeric CNPJ, with letters worth their ASCII code minus 48', () => {
    // The example the Receita Federal published for the new format.
    expect(isValidCnpj('12.ABC.345/01DE-35')).toBe(true);
    expect(isValidCnpj('12abc34501de35')).toBe(true);
    expect(isValidCnpj('12ABC34501DE36')).toBe(false);
    // Letters are allowed only before the two check digits.
    expect(isValidCnpj('12ABC34501DE3A')).toBe(false);
    expect(normalizeTaxId('12.ABC.345/01DE-35')).toBe('12ABC34501DE35');
  });

  it('checks a CPF the same way', () => {
    expect(isValidCpf('529.982.247-25')).toBe(true);
    expect(isValidCpf('52998224726')).toBe(false);
    expect(isValidCpf('00000000000')).toBe(false);
  });

  it('accepts either kind', () => {
    expect(isValidTaxId('52998224725')).toBe(true);
    expect(isValidTaxId('21154554000113')).toBe(true);
    expect(isValidTaxId('123')).toBe(false);
  });
});
