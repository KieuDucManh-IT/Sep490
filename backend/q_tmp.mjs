import 'dotenv/config';
import mongoose from 'mongoose';
await mongoose.connect(process.env.MONGODB_URI,{serverSelectionTimeoutMS:15000});
const db=mongoose.connection.db;
const id=new mongoose.Types.ObjectId('6b0d83ecffa6bce7b3bafe33');
const item=await db.collection('inventoryitems').findOne({_id:id});
console.log('ITEM',JSON.stringify(item));
if(item){console.log('LOC',JSON.stringify(await db.collection('inventorylocations').findOne({_id:item.locationId},{projection:{name:1,type:1,status:1,shopId:1}})));
console.log('BAL',JSON.stringify(await db.collection('inventorybalances').find({variantId:item.variantId,locationId:item.locationId}).toArray()));
console.log('MOV',JSON.stringify(await db.collection('stockmovements').find({itemId:id}).sort({createdAt:1}).project({movementType:1,quantityChange:1,locationId:1,note:1,createdAt:1}).toArray()));}
await mongoose.disconnect();
