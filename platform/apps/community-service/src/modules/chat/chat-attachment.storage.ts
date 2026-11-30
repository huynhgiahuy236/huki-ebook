import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  UploadApiErrorResponse,
  UploadApiResponse,
  v2 as cloudinary,
} from "cloudinary";
import { randomUUID } from "crypto";
import { MessageAttachmentDto } from "./dto/chat.dto";
import { AttachmentType } from "../../entities/message.schema";

@Injectable()
export class ChatAttachmentStorage {
  private readonly logger = new Logger(ChatAttachmentStorage.name);
  private readonly hasCloudinaryConfig: boolean;

  constructor(config: ConfigService) {
    const cloudName =
      config.get<string>("storage.cloudinary.cloudName") ||
      config.get<string>("CLOUDINARY_CLOUD_NAME") ||
      process.env.CLOUDINARY_CLOUD_NAME;
    const apiKey =
      config.get<string>("storage.cloudinary.apiKey") ||
      config.get<string>("CLOUDINARY_API_KEY") ||
      process.env.CLOUDINARY_API_KEY;
    const apiSecret =
      config.get<string>("storage.cloudinary.apiSecret") ||
      config.get<string>("CLOUDINARY_API_SECRET") ||
      process.env.CLOUDINARY_API_SECRET;

    this.hasCloudinaryConfig = Boolean(cloudName && apiKey && apiSecret);
    if (this.hasCloudinaryConfig) {
      cloudinary.config({
        cloud_name: cloudName,
        api_key: apiKey,
        api_secret: apiSecret,
        secure: true,
      });
    } else {
      this.logger.warn("Cloudinary credentials missing; using inline data URI fallback for chat images.");
    }
  }

  async uploadMany(
    conversationId: string,
    files: Express.Multer.File[] = [],
  ): Promise<MessageAttachmentDto[]> {
    return Promise.all(files.map((file) => this.upload(conversationId, file)));
  }

  private buildDataUriFallback(
    file: Express.Multer.File,
    type: AttachmentType,
  ): MessageAttachmentDto {
    const dataUri = `data:${file.mimetype || "image/png"};base64,${file.buffer.toString("base64")}`;
    return {
      type,
      url: dataUri,
      name: file.originalname,
      size: file.size,
      ...(type === "IMAGE" ? { thumbnail: dataUri } : {}),
    };
  }

  private upload(
    conversationId: string,
    file: Express.Multer.File,
  ): Promise<MessageAttachmentDto> {
    const isImage = file.mimetype.startsWith("image/");
    const isVideo = file.mimetype.startsWith("video/");
    const type: AttachmentType = isImage ? "IMAGE" : isVideo ? "VIDEO" : "FILE";
    if (!file.buffer?.length) {
      throw new BadRequestException("Attachment file is empty");
    }

    if (!this.hasCloudinaryConfig && isImage && file.size <= 3 * 1024 * 1024) {
      return Promise.resolve(this.buildDataUriFallback(file, type));
    }

    return new Promise((resolve, reject) => {
      const publicId = `chat/${conversationId}/${randomUUID()}`;
      const stream = cloudinary.uploader.upload_stream(
        {
          public_id: publicId,
          resource_type: isImage ? "image" : isVideo ? "video" : "raw",
          overwrite: false,
        },
        (
          error: UploadApiErrorResponse | undefined,
          result: UploadApiResponse | undefined,
        ) => {
          if (error || !result) {
            if (isImage && file.size <= 3 * 1024 * 1024) {
              this.logger.warn(`Cloudinary upload failed (${error?.message || 'unknown'}), falling back to inline data URI.`);
              resolve(this.buildDataUriFallback(file, type));
              return;
            }
            reject(error ?? new Error("Attachment upload failed"));
            return;
          }
          resolve({
            type,
            url: result.secure_url,
            name: file.originalname,
            size: file.size,
            ...(isImage
              ? {
                  thumbnail: cloudinary.url(result.public_id, {
                    width: 400,
                    height: 400,
                    crop: "limit",
                    secure: true,
                  }),
                }
              : {}),
          });
        },
      );
      stream.end(file.buffer);
    });
  }
}
