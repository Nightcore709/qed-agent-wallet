/**
 * Made-up list files in the two documented formats, for the simulators and the tests. Every name is invented; none is a real person or company.
 * (The real lists are never fetched or kept in this repository.)
 */
const q = (s: string): string => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
const row = (cells: string[]): string => cells.map(q).join(',')

const UK_HEAD = ['Last Updated', 'Unique ID', 'OFSI Group ID', 'UN Reference Number', 'Name 6', 'Name 1', 'Name 2', 'Name 3', 'Name 4', 'Name 5', 'Name type', 'Alias strength', 'Title', 'Regime Name', 'Individual, Entity, Ship', 'D.O.B', 'Nationality(/ies)']
const uk = (updated: string, id: string, surname: string, first: string, type: string, strength: string, regime: string, kind: string, dob: string, nat: string): string[] => [updated, id, '', '', surname, first, '', '', '', '', type, strength, '', regime, kind, dob, nat]
export const UK_CSV = [
  'UK Sanctions List (fixture, invented names)',
  row(UK_HEAD),
  row(uk('02/12/2026', 'TST0001', 'Kalidreth', 'Zorvan', 'Primary name', '', 'Test Regime One', 'Individual', '14/03/1971', 'Testland')),
  row(uk('02/12/2026', 'TST0001', 'Kalidreth', 'Z', 'Alias', 'low quality', 'Test Regime One', 'Individual', '14/03/1971', 'Testland')),
  row(uk('02/12/2026', 'TST0001', 'Kalidret', 'Zorvan', 'Alias', 'good quality', 'Test Regime One', 'Individual', '14/03/1971', 'Testland')),
  row(uk('05/12/2026', 'TST0002', 'Quillfarrow Trading Company Limited', '', 'Primary name', '', 'Test Regime Two', 'Entity', '', '')),
  row(uk('05/12/2026', 'TST0003', 'Venmarsh', 'Ilsabet', 'Primary name', '', 'Test Regime Two', 'Individual', '**/**/1966', 'Testland')),
  row(uk('09/12/2026', 'TST0004', 'Al-Dwenmor', 'Hadrian', 'Primary name', '', 'Test Regime One', 'Individual', '01/01/1980', 'Testland')),
].join('\n') + '\n'

export const OFAC_SDN_CSV = [
  ['9001', 'MORVELDT, Casimir Orlo', 'individual', 'TEST-PROGRAM', '-0-', '-0-', '-0-', '-0-', '-0-', '-0-', '-0-', 'DOB 22 Aug 1969; POB Testville; nationality Testland'],
  ['9002', 'HALCYON BRIDGE HOLDINGS', '-0-', 'TEST-PROGRAM', '-0-', '-0-', '-0-', '-0-', '-0-', '-0-', '-0-', 'Registration ID 000-TEST'],
  ['9003', 'SEA LANTERN', 'vessel', 'TEST-PROGRAM', '-0-', '-0-', 'Cargo', '-0-', '-0-', 'Testland', '-0-', 'IMO 0000000'],
].map(row).join('\n') + '\n'
export const OFAC_ALT_CSV = [
  ['9001', '1', 'aka', 'MORVELT, Casimir', '-0-'],
  ['9001', '2', 'fka', 'ORLO, Casimir', '-0-'],
].map(row).join('\n') + '\n'

// EU consolidated list, XML 1.1: the instance file's elements as the research note read them (docs/research/qed-research-intel/20261210-r17-sanctions-list-sources.md,
// section 5.2). The attribute that holds the name text (`wholeName` here) is NOT VERIFIED. Invented names.
export const EU_XML = `<?xml version="1.0" encoding="UTF-8"?>
<export xmlns="http://eu.europa.ec/fpi/fsd/export" generationDate="2026-12-09T05:00:00.000+01:00" globalFileId="999">
  <sanctionEntity euReferenceNumber="EU.0001.01" unitedNationId="" logicalId="EU0001" designationDetails="">
    <remark>Invented for tests.</remark>
    <regulation programme="TEST" numberTitle="Test Regulation 1/2026" publicationDate="2026-12-07"/>
    <subjectType code="person"/>
    <nameAlias wholeName="Brannoch Delmar" strong="true" nameLanguage="EN"/>
    <nameAlias wholeName="B. Delmar" strong="false" nameLanguage="EN"/>
    <citizenship countryIso2Code="XX" countryDescription="Testland"/>
    <birthdate birthdate="1975-09-09" year="1975" circa="false" calendarType="GREGORIAN"/>
  </sanctionEntity>
  <sanctionEntity euReferenceNumber="EU.0002.02" unitedNationId="" logicalId="EU0002" designationDetails="">
    <regulation programme="TEST" numberTitle="Test Regulation 2/2026" publicationDate="2026-11-20"/>
    <subjectType code="enterprise"/>
    <nameAlias wholeName="Ostrander Freight &amp; Logistics" strong="true" nameLanguage="EN"/>
  </sanctionEntity>
</export>
`

// UN consolidated list XML: the elements of https://scsanctions.un.org/sc-sanctions.xsd as the research note read them (section 5.3). Invented names.
export const UN_XML = `<?xml version="1.0" encoding="UTF-8"?>
<CONSOLIDATED_LIST xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="https://scsanctions.un.org/sc-sanctions.xsd" dateGenerated="2026-12-09T06:00:00.000Z">
  <INDIVIDUALS>
    <INDIVIDUAL>
      <DATAID>900001</DATAID>
      <VERSIONNUM>1</VERSIONNUM>
      <FIRST_NAME>Pellam</FIRST_NAME>
      <SECOND_NAME>Orrin</SECOND_NAME>
      <THIRD_NAME>Vask</THIRD_NAME>
      <UN_LIST_TYPE>Test Committee</UN_LIST_TYPE>
      <REFERENCE_NUMBER>UNT0001</REFERENCE_NUMBER>
      <LISTED_ON>2026-06-01</LISTED_ON>
      <INDIVIDUAL_ALIAS><QUALITY>Low</QUALITY><ALIAS_NAME>P. Vask</ALIAS_NAME></INDIVIDUAL_ALIAS>
      <INDIVIDUAL_DATE_OF_BIRTH><TYPE_OF_DATE>EXACT</TYPE_OF_DATE><DATE>1968-04-02</DATE></INDIVIDUAL_DATE_OF_BIRTH>
      <INDIVIDUAL_DATE_OF_BIRTH><TYPE_OF_DATE>BETWEEN</TYPE_OF_DATE><FROM_YEAR>1970</FROM_YEAR><TO_YEAR>1972</TO_YEAR></INDIVIDUAL_DATE_OF_BIRTH>
      <NATIONALITY><VALUE>Testland</VALUE></NATIONALITY>
    </INDIVIDUAL>
  </INDIVIDUALS>
  <ENTITIES>
    <ENTITY>
      <DATAID>900002</DATAID>
      <FIRST_NAME>Tarnwick Holdings &amp; Co</FIRST_NAME>
      <UN_LIST_TYPE>Test Committee</UN_LIST_TYPE>
      <REFERENCE_NUMBER>UNT0002</REFERENCE_NUMBER>
      <ENTITY_ALIAS><QUALITY>Good</QUALITY><ALIAS_NAME>Tarnwick Group</ALIAS_NAME></ENTITY_ALIAS>
    </ENTITY>
  </ENTITIES>
</CONSOLIDATED_LIST>
`
