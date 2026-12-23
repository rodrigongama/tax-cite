import { describe, expect, it, vi } from 'vitest';
import { createCnpjLookup } from './cnpj-lookup.js';
import { ToolError } from './tool-error.js';

const REGISTRY = {
  cnpj: '15579196000198',
  razao_social: 'FUNDACAO DE CULTURA DE MATO GROSSO DO SUL',
  nome_fantasia: '',
  descricao_situacao_cadastral: 'ATIVA',
  data_situacao_cadastral: '2005-11-03',
  cnae_fiscal: 9493600,
  cnae_fiscal_descricao:
    'Atividades de organizações associativas ligadas à cultura e à arte',
  natureza_juridica: 'Fundação Pública de Direito Público Estadual',
  municipio: 'CAMPO GRANDE',
  uf: 'MS',
  data_inicio_atividade: '1990-01-01',
  opcao_pelo_simples: false,
  opcao_pelo_mei: false,
  qsa: [{ nome_socio: 'A PARTNER' }],
  email: 'contact@example.org',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

describe('createCnpjLookup', () => {
  it('maps the registry without partners or contacts, and sends a User-Agent', async () => {
    const fetchFn = vi.fn(async () => json(REGISTRY));
    const lookup = createCnpjLookup({ url: 'http://registry', fetchFn });
    const record = await lookup.lookup('15.579.196/0001-98');
    expect(record).toEqual({
      cnpj: '15579196000198',
      legalName: 'FUNDACAO DE CULTURA DE MATO GROSSO DO SUL',
      tradeName: null,
      status: 'ATIVA',
      statusSince: '2005-11-03',
      mainActivity: {
        code: '9493600',
        description:
          'Atividades de organizações associativas ligadas à cultura e à arte',
      },
      legalNature: 'Fundação Pública de Direito Público Estadual',
      municipality: 'CAMPO GRANDE',
      uf: 'MS',
      startDate: '1990-01-01',
      simplesNacional: false,
      mei: false,
    });
    expect(fetchFn).toHaveBeenCalledWith(
      'http://registry/15579196000198',
      expect.objectContaining({
        headers: expect.objectContaining({ 'user-agent': 'taxcite/1.0' }),
      }),
    );
  });

  it('refuses a CNPJ with wrong check digits without calling the registry', async () => {
    const fetchFn = vi.fn();
    const lookup = createCnpjLookup({ fetchFn });
    await expect(lookup.lookup('15.579.196/0001-99')).rejects.toThrow(
      'check digits',
    );
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('keeps the letters of an alphanumeric CNPJ', async () => {
    const fetchFn = vi.fn(async () => json({}, 404));
    const lookup = createCnpjLookup({ url: 'http://registry', fetchFn });
    await expect(lookup.lookup('12.ABC.345/01DE-35')).rejects.toThrow(
      'not in the public registry',
    );
    expect(fetchFn).toHaveBeenCalledWith(
      'http://registry/12ABC34501DE35',
      expect.anything(),
    );
  });

  it('tells the model to retry when the registry fails', async () => {
    const lookup = createCnpjLookup({ fetchFn: async () => json({}, 503) });
    await expect(lookup.lookup('15579196000198')).rejects.toThrow(ToolError);
    await expect(lookup.lookup('15579196000198')).rejects.toThrow('HTTP 503');
  });

  it('answers again from the cache for 24 hours', async () => {
    let now = 0;
    const fetchFn = vi.fn(async () => json(REGISTRY));
    const lookup = createCnpjLookup({ fetchFn, now: () => now });
    await lookup.lookup('15579196000198');
    now = 23 * 3_600_000;
    await lookup.lookup('15.579.196/0001-98');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    now = 25 * 3_600_000;
    await lookup.lookup('15579196000198');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
});
