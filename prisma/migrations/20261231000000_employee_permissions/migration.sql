-- What an owner or the super admin can hand to one employee of a charity
ALTER TYPE "AdminPermissionKey" ADD VALUE 'fundraising.manage';
ALTER TYPE "AdminPermissionKey" ADD VALUE 'distributions.manage';
