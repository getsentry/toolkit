import accessDefinitionsData from "./accessDefinitions.json" with { type: "json" };

// Access definition for UI/external consumption
export interface AccessDefinition {
  id: string;
  name: string;
  description: string;
  defaultEnabled: boolean;
  deprecated?: boolean;
  order: number;
  toolCount?: number;
  tools?: Array<{
    name: string;
    description: string;
    requiredScopes: string[];
  }>;
}

const accessDefinitions = accessDefinitionsData as AccessDefinition[];

export default accessDefinitions;
