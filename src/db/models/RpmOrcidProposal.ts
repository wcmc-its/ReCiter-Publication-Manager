import * as Sequelize from 'sequelize';
import { DataTypes, Model, Optional } from 'sequelize';

// reciterdb `rpm_orcid_proposal` (ReCiterDB setup/table_rpm_orcid_proposal_v3.23.sql): a byline iD
// a curator sent to Scholars from the /authorships ORCID panel. Written by RPM, read by Scholars.
// PK (cwid, orcid) plus UNIQUE (orcid): one open proposal per iD. Pass logging: false on every call.

export interface RpmOrcidProposalAttributes {
  cwid: string;
  orcid: string;
  pmid?: number | null;
  subject_name?: string | null;
  subject_title?: string | null;
  subject_department?: string | null;
  proposed_by: string;
  proposed_at: Date;
}

export type RpmOrcidProposalOptionalAttributes = "pmid" | "subject_name" | "subject_title" | "subject_department";
export type RpmOrcidProposalCreationAttributes = Optional<RpmOrcidProposalAttributes, RpmOrcidProposalOptionalAttributes>;

export class RpmOrcidProposal extends Model<RpmOrcidProposalAttributes, RpmOrcidProposalCreationAttributes> implements RpmOrcidProposalAttributes {
  cwid!: string;
  orcid!: string;
  pmid?: number | null;
  subject_name?: string | null;
  subject_title?: string | null;
  subject_department?: string | null;
  proposed_by!: string;
  proposed_at!: Date;

  static initModel(sequelize: Sequelize.Sequelize): typeof RpmOrcidProposal {
    RpmOrcidProposal.init({
      cwid: { type: DataTypes.STRING(32), allowNull: false, primaryKey: true },
      orcid: { type: DataTypes.CHAR(19), allowNull: false, primaryKey: true },
      pmid: { type: DataTypes.BIGINT, allowNull: true },
      subject_name: { type: DataTypes.STRING(255), allowNull: true },
      subject_title: { type: DataTypes.STRING(255), allowNull: true },
      subject_department: { type: DataTypes.STRING(255), allowNull: true },
      proposed_by: { type: DataTypes.STRING(64), allowNull: false },
      proposed_at: { type: DataTypes.DATE, allowNull: false },
    }, {
      sequelize,
      modelName: 'RpmOrcidProposal',  // pinned against `next build` minification
      tableName: 'rpm_orcid_proposal',
      timestamps: false,
    });
    return RpmOrcidProposal;
  }
}
