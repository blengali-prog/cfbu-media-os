/**
 * Team colors and short marks for ranking graphics. Colors are each school's primary brand color.
 * Logos are trademarks: drop the school's logo file at assets/teams/<slug>.png (from the
 * licensed library) and the ranking templates use it; until then the tile shows `mark` in Anton.
 */
export interface Team { slug: string; name: string; mark: string; primary: string; secondary: string }

const T = (slug: string, name: string, mark: string, primary: string, secondary = "#FFFFFF"): Team => ({ slug, name, mark, primary, secondary });

export const TEAMS: Record<string, Team> = Object.fromEntries([
  T("alabama", "Alabama", "BAMA", "#9E1B32"),
  T("arizona", "Arizona", "ARIZ", "#0C234B", "#AB0520"),
  T("arizona-state", "Arizona State", "ASU", "#8C1D40", "#FFC627"),
  T("auburn", "Auburn", "AU", "#0C2340", "#E87722"),
  T("boise-state", "Boise State", "BSU", "#0033A0", "#D64309"),
  T("byu", "BYU", "BYU", "#0047BA"),
  T("cal", "California", "CAL", "#003262", "#FDB515"),
  T("clemson", "Clemson", "CLEM", "#F56600", "#522D80"),
  T("duke", "Duke", "DUKE", "#003087"),
  T("florida", "Florida", "UF", "#0021A5", "#FA4616"),
  T("florida-state", "Florida State", "FSU", "#782F40", "#CEB888"),
  T("georgia", "Georgia", "UGA", "#BA0C2F", "#000000"),
  T("georgia-tech", "Georgia Tech", "GT", "#003057", "#B3A369"),
  T("houston", "Houston", "UH", "#C8102E"),
  T("illinois", "Illinois", "ILL", "#13294B", "#E84A27"),
  T("indiana", "Indiana", "IU", "#990000"),
  T("iowa", "Iowa", "IOWA", "#000000", "#FFCD00"),
  T("iowa-state", "Iowa State", "ISU", "#C8102E", "#F1BE48"),
  T("kansas-state", "Kansas State", "KSU", "#512888"),
  T("kentucky", "Kentucky", "UK", "#0033A0"),
  T("liberty", "Liberty", "LIB", "#0A254E", "#C41230"),
  T("louisville", "Louisville", "LOU", "#AD0000", "#000000"),
  T("lsu", "LSU", "LSU", "#461D7C", "#FDD023"),
  T("miami", "Miami", "UM", "#F47321", "#005030"),
  T("michigan", "Michigan", "MICH", "#00274C", "#FFCB05"),
  T("missouri", "Missouri", "MIZ", "#F1B82D", "#000000"),
  T("nebraska", "Nebraska", "NEB", "#E41C38"),
  T("north-carolina", "North Carolina", "UNC", "#7BAFD4", "#13294B"),
  T("notre-dame", "Notre Dame", "ND", "#0C2340", "#C99700"),
  T("ohio-state", "Ohio State", "OSU", "#BB0000", "#666666"),
  T("oklahoma", "Oklahoma", "OU", "#841617"),
  T("oklahoma-state", "Oklahoma State", "OKST", "#FF7300", "#000000"),
  T("ole-miss", "Ole Miss", "MISS", "#14213D", "#CE1126"),
  T("oregon", "Oregon", "UO", "#154733", "#FEE123"),
  T("penn-state", "Penn State", "PSU", "#041E42"),
  T("pittsburgh", "Pittsburgh", "PITT", "#003594", "#FFB81C"),
  T("smu", "SMU", "SMU", "#CC0035", "#354CA1"),
  T("south-carolina", "South Carolina", "SC", "#73000A", "#000000"),
  T("tcu", "TCU", "TCU", "#4D1979"),
  T("tennessee", "Tennessee", "TENN", "#FF8200"),
  T("texas", "Texas", "TEX", "#BF5700"),
  T("texas-am", "Texas A&M", "A&M", "#500000"),
  T("texas-tech", "Texas Tech", "TTU", "#CC0000", "#000000"),
  T("ucla", "UCLA", "UCLA", "#2D68C4", "#F2A900"),
  T("usc", "USC", "USC", "#990000", "#FFC72C"),
  T("utah", "Utah", "UTAH", "#CC0000"),
  T("utsa", "UTSA", "UTSA", "#0C2340", "#F15A22"),
  T("vanderbilt", "Vanderbilt", "VU", "#000000", "#CFAE70"),
  T("virginia", "Virginia", "UVA", "#232D4B", "#F84C1E"),
  T("virginia-tech", "Virginia Tech", "VT", "#630031", "#CF4420"),
  T("wake-forest", "Wake Forest", "WAKE", "#9E7E38", "#000000"),
  T("washington", "Washington", "UW", "#4B2E83", "#B7A57A"),
  T("wisconsin", "Wisconsin", "WIS", "#C5050C"),
].map((t) => [t.slug, t]));

export function team(slug: string): Team {
  const t = TEAMS[slug];
  if (!t) throw new Error(`Unknown team "${slug}". Add it to src/brands/cfb-university/teams.ts`);
  return t;
}
