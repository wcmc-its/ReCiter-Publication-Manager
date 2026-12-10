import * as Sequelize from 'sequelize';
import { DataTypes, Model, Optional } from 'sequelize';

// reciterdb `scholars_person_orcid` (ReCiterDB setup/table_rpm_orcid_proposal_v3.23.sql): every Not in
// Scholars decision, full-replaced nightly by Scholars (prod only). Read only here.

export interface ScholarsPersonOrcidAttributes {
  cwid: string;
  orcid: string;
  status: string; // 'confirmed' | 'dismissed'
  decided_at: Date;
  decided_by?: string | null;
}

export type ScholarsPersonOrcidCreationAttributes = Optional<ScholarsPersonOrcidAttributes, "decided_by">;

export class ScholarsPersonOrcid extends Model<ScholarsPersonOrcidAttributes, ScholarsPersonOrcidCreationAttributes> implements ScholarsPersonOrcidAttributes {
  cwid!: string;
  orcid!: string;
  status!: string;
  decided_at!: Date;
  decided_by?: string | null;

  static initModel(sequelize: Sequelize.Sequelize): typeof ScholarsPersonOrcid {
    ScholarsPersonOrcid.init({
      cwid: { type: DataTypes.STRING(32), allowNull: false, primaryKey: true },
      orcid: { type: DataTypes.CHAR(19), allowNull: false, primaryKey: true },
      status: { type: DataTypes.STRING(16), allowNull: false },
      decided_at: { type: DataTypes.DATE, allowNull: false },
      decided_by: { type: DataTypes.STRING(64), allowNull: true },
    }, {
      sequelize,
      modelName: 'ScholarsPersonOrcid',  // pinned against `next build` minification
      tableName: 'scholars_person_orcid',
      timestamps: false,
    });
    return ScholarsPersonOrcid;
  }
}
